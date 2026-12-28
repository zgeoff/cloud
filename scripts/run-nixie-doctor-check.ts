import { constants } from 'node:fs';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Clock } from '@zgeoff/std';
import { systemClock, toSettledResult } from '@zgeoff/std';
import { buildPullImageArgv } from './build-pull-image-argv.ts';
import { findJSONField } from './find-json-field.ts';
import { createNixieVerifyKubeconfig } from './nixie-verify/create-nixie-verify-kubeconfig.ts';
import { findNixieVersion } from './nixie-verify/find-nixie-version.ts';
import { readAdminCluster } from './nixie-verify/read-admin-cluster.ts';
import { shouldRetryDoctor } from './nixie-verify/should-retry-doctor.ts';
import { writeNixieDoctorKubeconfig } from './nixie-verify/write-nixie-doctor-kubeconfig.ts';
import { parsePinTable } from './release/parse-pin-table.ts';
import { pinTableFile } from './release/pin-table-file.ts';
import type { RunOptions, RunResult, Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';
import { toPulledBase } from './to-pulled-base.ts';

export interface RunNixieDoctorCheckOptions {
  readonly run: Runner;

  // the applied commit's stack config, whose nixie pin names the release to check
  readonly stackConfigPath: string;
  readonly pinTablePath?: string;

  // the release job's admin kubeconfig, which only mints the doctor's token on the runner
  readonly adminKubeconfig: string;

  // an empty folder for nixie's checkout and the doctor's kubeconfig
  readonly workDir: string;

  // the folder that holds the doctor container's Dockerfile, which readTextFile reads
  readonly imageContext: string;
  readonly readTextFile: (path: string) => Promise<string>;

  // the runner's kubectl, which the container gets read-only
  readonly kubectlPath: string;

  // the uid:gid the container runs as, which owns the checkout and the doctor's kubeconfig
  readonly user: string;

  // what git and docker on the runner inherit: PATH and HOME, and nothing of the job's credentials
  readonly path: string;
  readonly home: string;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
  readonly clock: Pick<Clock, 'sleep'>;
}

const nixieRepoURL = 'https://github.com/zgeoff/nixie.git';
const image = 'nixie-doctor-check:local';
const container = 'nixie-doctor-check';

// how long a call that its timeout's SIGTERM did not stop gets before SIGKILL; the step's
// timeout covers every call's timeout and this
const forceStopAfterMs = 10_000;

// nixie re-checks each health part every 30 s and keeps the answer, so one slow round, such as under
// the apply's load, reads as degraded until the next. Each later try reads a new round, and a fault
// that outlasts every try still fails.
const doctorTries = 3;
const doctorRetryAfterMs = 45_000;
const doctorTimeoutMs = 180_000;

// the token outlives every try of the doctor, their SIGKILLs and the waits between them
const tokenDuration = '15m';

// Runs nixie's prod doctor, from the pinned release, as the read-only nixie-verify account. nixie's
// code and dependencies run in a container that holds only the checkout, that account's
// kubeconfig and kubectl, so they never reach the admin kubeconfig or another file of the job.
export async function runNixieDoctorCheck(
  options: Readonly<RunNixieDoctorCheckOptions>,
): Promise<number> {
  if (options.adminKubeconfig === '') {
    options.printErr('run-nixie-doctor-check: KUBECONFIG names no admin kubeconfig\n');

    return 1;
  }

  if (options.kubectlPath === '') {
    options.printErr('run-nixie-doctor-check: no kubectl on PATH for the container\n');

    return 1;
  }

  const stackConfigText = await readFile(options.stackConfigPath, 'utf8');

  const version = findNixieVersion(stackConfigText);

  if (version === null) {
    options.printErr(
      `run-nixie-doctor-check: ${options.stackConfigPath} pins no nixie image with a version\n`,
    );

    return 1;
  }

  const checkout = join(options.workDir, 'nixie');
  const kubeconfigDirectory = join(options.workDir, 'kube');
  const env = { PATH: options.path, HOME: options.home };
  const dockerfile = join(options.imageContext, 'Dockerfile');

  const dockerfileText = await options.readTextFile(dockerfile);

  const base = toPulledBase(dockerfile, dockerfileText);

  if ('refusal' in base) {
    options.printErr(`run-nixie-doctor-check: ${base.refusal}\n`);

    return 1;
  }

  const prepared = await runSteps(options, [
    {
      what: `check out nixie v${version}`,
      argv: [
        'git',
        '-c',
        'advice.detachedHead=false',
        'clone',
        '--quiet',
        '--depth',
        '1',
        '--branch',
        `v${version}`,
        nixieRepoURL,
        checkout,
      ],
      options: { env, timeoutMs: 120_000 },
    },
    {
      // wringer fingerprints a run's change against the branch main, which a clone of a tag lacks
      what: 'create the branch main',
      argv: ['git', '-C', checkout, 'switch', '--quiet', '--create', 'main'],
      options: { env, timeoutMs: 30_000 },
    },
    {
      // 4 pulls and the 100 s the pull script waits between them, so a pull that the registry
      // fails is tried again, where the build would fail on it
      what: "pull the doctor's base image",
      argv: buildPullImageArgv(base.image),
      options: { env, timeoutMs: 240_000 },
    },
    {
      what: "build the doctor's container image",
      argv: ['docker', 'build', '--quiet', '--tag', image, options.imageContext],
      options: { env, timeoutMs: 300_000 },
    },
  ]);

  if (!prepared) {
    return 1;
  }

  if (!(await matchesRelease(options, checkout, version, stackConfigText))) {
    options.printErr('run-nixie-doctor-check: v2 checkout or image differs from the release pin\n');

    return 1;
  }

  const apiHost = await readAPIHost(options);

  if (!apiHost.ok) {
    options.printErr(`run-nixie-doctor-check: ${apiHost.error}\n`);

    return 1;
  }

  await mkdir(kubeconfigDirectory, { mode: 0o700 });

  const paths = { checkout, kubeconfigDirectory, version, apiHost };

  // the container and the kubeconfig go even when a step throws, and the throw then goes on
  const outcome = await toSettledResult(startAndRunContainer(options, paths));

  const removed = await runBounded(options.run, ['docker', 'rm', '--force', container], {
    env,
    timeoutMs: 30_000,
  });

  await rm(kubeconfigDirectory, { recursive: true, force: true });

  if (outcome.status === 'rejected') {
    throw outcome.reason;
  }

  if (removed.exitCode !== 0) {
    options.printErr(
      `run-nixie-doctor-check: could not remove the doctor's container (exit ${String(removed.exitCode)}): ${removed.stderr.toString().trim()}\n`,
    );

    return 1;
  }

  return outcome.value;
}

interface BoundedRunOptions extends Omit<RunOptions, 'forceStop'> {
  readonly timeoutMs: number;
}

interface Step {
  readonly what: string;
  readonly argv: readonly string[];
  readonly options: BoundedRunOptions;
}

async function runSteps(
  options: Readonly<RunNixieDoctorCheckOptions>,
  steps: readonly Step[],
): Promise<boolean> {
  for (const step of steps) {
    const ran = await runBounded(options.run, step.argv, step.options);

    if (ran.exitCode !== 0) {
      options.printErr(
        `run-nixie-doctor-check: could not ${step.what} (exit ${String(ran.exitCode)}): ${ran.stderr.toString().trim()}\n`,
      );

      return false;
    }
  }

  return true;
}

// A call that outlives its timeout fails, even when it exits 0 after the SIGTERM, and one that
// ignores the SIGTERM gets SIGKILL.
async function runBounded(
  run: Runner,
  argv: readonly string[],
  options: Readonly<BoundedRunOptions>,
): Promise<RunResult> {
  const forceStop = AbortSignal.timeout(options.timeoutMs + forceStopAfterMs);

  const ran = await run(argv, { ...options, forceStop });

  return ran.timedOut && ran.exitCode === 0 ? { ...ran, exitCode: 124 } : ran;
}

async function matchesRelease(
  options: Readonly<RunNixieDoctorCheckOptions>,
  checkout: string,
  version: string,
  stack: string,
): Promise<boolean> {
  const text = await toSettledResult(readFile(options.pinTablePath ?? pinTableFile, 'utf8'));

  if (text.status === 'rejected') {
    return false;
  }

  const table = parsePinTable(text.value);
  const entry = table instanceof Error ? undefined : table['nixie'];
  const commit = entry?.['commit'];
  const config = findJSONField(Bun.YAML.parse(stack), 'config');
  const ref = findJSONField(findJSONField(config, 'geoff-cloud:nixie'), 'image');

  if (
    commit === undefined ||
    !/^[a-f0-9]{40}$/u.test(commit) ||
    entry?.['version'] !== version ||
    ref !== `ghcr.io/zgeoff/nixie:${version}@${entry['digest'] ?? ''}`
  ) {
    return false;
  }

  const head = await runBounded(options.run, ['git', '-C', checkout, 'rev-parse', 'HEAD'], {
    env: { PATH: options.path, HOME: options.home },
    timeoutMs: 30_000,
  });

  return head.exitCode === 0 && head.stdout.toString().trim() === commit;
}

interface APIHost {
  readonly name: string;
  readonly address: string;
}

type APIHostRead =
  | ({ readonly ok: true } & APIHost)
  | { readonly ok: false; readonly error: string };

// The k3s API's host name in the admin kubeconfig, and the IPv4 address the runner's own resolver
// gives it: glibc through systemd-resolved, which sends a tailnet name to the tailnet's DNS.
async function readAPIHost(options: Readonly<RunNixieDoctorCheckOptions>): Promise<APIHostRead> {
  const cluster = await readAdminCluster(makeBoundedRunner(options.run), options.adminKubeconfig);

  if (!cluster.ok) {
    return cluster;
  }

  const name = new URL(cluster.server).hostname;

  const looked = await runBounded(options.run, ['getent', 'ahostsv4', name], {
    env: { PATH: options.path, HOME: options.home },
    timeoutMs: 30_000,
  });

  const address = findFirstAddress(looked.stdout.toString());

  if (looked.exitCode !== 0 || address === null) {
    return {
      ok: false,
      error: `the runner's resolver has no IPv4 address for the API's host (getent exit ${String(looked.exitCode)})`,
    };
  }

  return { ok: true, name, address };
}

// kubectl's calls get the same SIGKILL as every other call
function makeBoundedRunner(run: Runner): Runner {
  return (argv, runOptions) =>
    runBounded(run, argv, { ...runOptions, timeoutMs: runOptions?.timeoutMs ?? 30_000 });
}

// getent prints one address per line, first in its first column
function findFirstAddress(getentOutput: string): string | null {
  const address = getentOutput.trim().split(/\s+/u)[0] ?? '';

  return address === '' ? null : address;
}

interface DoctorPaths {
  readonly checkout: string;
  readonly kubeconfigDirectory: string;
  readonly version: string;
  readonly apiHost: APIHost;
}

async function startAndRunContainer(
  options: Readonly<RunNixieDoctorCheckOptions>,
  paths: Readonly<DoctorPaths>,
): Promise<number> {
  const started = await runSteps(options, [
    {
      what: "start the doctor's container",
      argv: buildContainerArgv(options, paths),
      options: { env: { PATH: options.path, HOME: options.home }, timeoutMs: 60_000 },
    },
  ]);

  return started ? runInContainer(options, paths) : 1;
}

// The container sees the checkout, the kubeconfig's folder read-only and the runner's kubectl
// read-only, shares the runner's network, and keeps no capability. Its /etc/hosts holds the API's
// name, because its own DNS lookup can reach the cloud's resolver, which knows no tailnet name.
function buildContainerArgv(
  options: Readonly<RunNixieDoctorCheckOptions>,
  paths: Readonly<DoctorPaths>,
): readonly string[] {
  return [
    'docker',
    'run',
    '--detach',
    '--name',
    container,
    '--network',
    'host',
    '--add-host',
    `${paths.apiHost.name}:${paths.apiHost.address}`,
    '--read-only',
    '--tmpfs',
    '/tmp',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--user',
    options.user,
    '--env',
    'HOME=/tmp',
    '--env',
    'NIXIE_PROD_KUBECONFIG=/kube/config',
    '--env',
    `NIXIE_PROD_VERSION=${paths.version}`,
    '--volume',
    `${paths.checkout}:/nixie`,
    '--volume',
    `${paths.kubeconfigDirectory}:/kube:ro`,
    '--volume',
    `${options.kubectlPath}:/usr/local/bin/kubectl:ro`,
    '--workdir',
    '/nixie',
    image,
    'sleep',
    'infinity',
  ];
}

async function runInContainer(
  options: Readonly<RunNixieDoctorCheckOptions>,
  paths: Readonly<DoctorPaths>,
): Promise<number> {
  const env = { PATH: options.path, HOME: options.home };

  const exec = (args: readonly string[], timeoutMs: number) =>
    runBounded(options.run, ['docker', 'exec', container, ...args], { env, timeoutMs });

  const apiHost = paths.apiHost;

  // -s files reads /etc/hosts alone, so the line below shows no DNS server answered
  const looked = await exec(['getent', '-s', 'files', 'hosts', apiHost.name], 30_000);

  const containerAddress =
    looked.exitCode === 0 ? findFirstAddress(looked.stdout.toString()) : null;

  // the logs are public, so they name the API's address and never its host name
  if (containerAddress !== apiHost.address) {
    options.printErr(
      `run-nixie-doctor-check: the doctor's container finds the API's host at ${containerAddress ?? 'no address'} in its /etc/hosts (getent exit ${String(looked.exitCode)}), and the runner's resolver gave ${apiHost.address}\n`,
    );

    return 1;
  }

  options.printOut(
    `the doctor's container resolves the API's host to ${apiHost.address} from its /etc/hosts, the runner's resolver's answer\n`,
  );

  const bunVersion = await exec(['bun', '--version'], 30_000);
  const wanted = await readFileInCheckout(join(paths.checkout, '.bun-version'));

  if (bunVersion.stdout.toString().trim() !== wanted.trim()) {
    options.printErr(
      `run-nixie-doctor-check: nixie v${paths.version} wants Bun ${wanted.trim()}, and the doctor's image has Bun ${bunVersion.stdout.toString().trim()}; move images/nixie-doctor/Dockerfile to it\n`,
    );

    return 1;
  }

  const installed = await runSteps(options, [
    {
      // the doctor runs none of the install scripts, which build nixie's web client and git hooks
      what: "install nixie's dependencies",
      argv: [
        'docker',
        'exec',
        container,
        'bun',
        'install',
        '--frozen-lockfile',
        '--ignore-scripts',
      ],
      options: { env, timeoutMs: 300_000 },
    },
  ]);

  if (!installed) {
    return 1;
  }

  const minted = await createNixieVerifyKubeconfig(makeBoundedRunner(options.run), {
    adminKubeconfig: options.adminKubeconfig,
    duration: tokenDuration,
  });

  if (!minted.ok) {
    options.printErr(`run-nixie-doctor-check: ${minted.error}\n`);

    return 1;
  }

  options.printOut(`::add-mask::${minted.token}\n`);

  await writeNixieDoctorKubeconfig(paths.kubeconfigDirectory, minted.text);

  return runDoctor(options, (args, timeoutMs) =>
    exec(['bun', 'run', '--silent', 'verify', ...args, '--target', 'prod'], timeoutMs),
  );
}

// Reads a file of nixie's checkout on the runner. It refuses a symlink, which a release could
// point at the admin kubeconfig or another job file, and gives '' for that or a missing file.
async function readFileInCheckout(path: string): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);

  if (file === null) {
    return '';
  }

  try {
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}

type Verify = (args: readonly string[], timeoutMs: number) => Promise<RunResult>;

// The verify CLI prints one JSON line per check and a last line with every result. Only check
// names, statuses and messages leave nixie's checks, never a log line or a record.
async function runDoctor(
  options: Readonly<RunNixieDoctorCheckOptions>,
  verify: Verify,
): Promise<number> {
  const attached = await verify(['attach'], 60_000);

  if (attached.exitCode !== 0) {
    options.printErr(
      `run-nixie-doctor-check: bun verify attach exited ${String(attached.exitCode)}: ${attached.stdout.toString().trim()}\n`,
    );

    return 1;
  }

  const checked = await runDoctorTries(options, verify);
  const detached = await verify(['detach'], 60_000);

  if (checked.exitCode !== 0) {
    options.printErr(
      `run-nixie-doctor-check: nixie's prod doctor exited ${String(checked.exitCode)}; its results are above\n${checked.stderr.toString()}`,
    );
  }

  if (detached.exitCode !== 0) {
    options.printErr(
      `run-nixie-doctor-check: bun verify detach exited ${String(detached.exitCode)}: ${detached.stdout.toString().trim()}\n`,
    );
  }

  if (checked.exitCode !== 0 || detached.exitCode !== 0) {
    return 1;
  }

  options.printOut('nixie prod doctor passed\n');

  return 0;
}

async function runDoctorTries(
  options: Readonly<RunNixieDoctorCheckOptions>,
  verify: Verify,
): Promise<RunResult> {
  for (let attempt = 1; ; attempt += 1) {
    const checked = await verify(['doctor'], doctorTimeoutMs);

    options.printOut(checked.stdout.toString());

    if (!shouldRetryDoctor({ exitCode: checked.exitCode, attempt, tries: doctorTries })) {
      return checked;
    }

    options.printErr(
      `run-nixie-doctor-check: nixie's prod doctor exited ${String(checked.exitCode)} on try ${String(attempt)} of ${String(doctorTries)}; trying again in ${String(doctorRetryAfterMs / 1000)} s, after nixie's next health round\n${checked.stderr.toString()}`,
    );

    await options.clock.sleep(doctorRetryAfterMs);
  }
}

if (import.meta.main) {
  process.exitCode = await runNixieDoctorCheck({
    run: runProcess,
    stackConfigPath: 'infra/Pulumi.prod.yaml',
    adminKubeconfig: process.env['KUBECONFIG'] ?? '',
    workDir: join(process.env['RUNNER_TEMP'] ?? '', 'nixie-doctor'),
    imageContext: 'images/nixie-doctor',
    readTextFile: (path) => readFile(path, 'utf8'),
    kubectlPath: Bun.which('kubectl') ?? '',
    user: `${String(process.getuid?.() ?? 0)}:${String(process.getgid?.() ?? 0)}`,
    path: process.env['PATH'] ?? '',
    home: process.env['HOME'] ?? '',
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
    clock: systemClock,
  });
}
