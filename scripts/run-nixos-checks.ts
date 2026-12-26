// Builds the NixOS flake's checks in the pinned Nix image, so you need no local Nix:
// `bun scripts/run-nixos-checks.ts [check…]`, every check by default. It imports nothing outside Bun,
// because the nixos-checks job installs no packages.

import { constants } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ExitError } from './exit-error.ts';
import { probeFile } from './probe-file.ts';
import { probeFilled } from './probe-filled.ts';
import { readNixImage } from './read-nix-image.ts';
import type { AttachedIO } from './run-attached-or-exit.ts';
import { runAttachedOrExit } from './run-attached-or-exit.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import { runConcurrently } from './run-concurrently.ts';
import { withExitCode } from './with-exit-code.ts';
import { withHeldSignals } from './with-held-signals.ts';

export interface RunNixOSChecksOptions extends AttachedIO {
  readonly args: readonly string[];

  // the file that pins NIX_IMAGE, beside the pull-nix-image.sh that pulls it
  readonly nixImagePath: string;

  // NIX_STORE_VOLUME, the Docker volume that keeps the Nix store between runs, empty for the
  // default. The host switch keeps its store in another, so a test build never shares the deploy
  // cache.
  readonly volume: string;

  // KVM_DEVICE, empty for /dev/kvm
  readonly kvmDevice: string;

  // NIXOS_CHECKS_CPUS, a docker --cpuset-cpus list such as 0-1, and NIXOS_CHECKS_MEMORY, a docker
  // size such as 7g, with swap off. They cap the Nix container, so a bigger runner can prove the
  // checks fit a smaller one. Empty sets no cap.
  readonly cpus: string;
  readonly memory: string;

  // NIXOS_CHECKS_CACHE, a local binary cache that scripts/write-nixos-checks-cache.ts writes. When
  // it holds a nix-cache-info, the build substitutes from it, unsigned, before it builds a path.
  readonly cache: string;

  // the folder that holds the run's private folder
  readonly tempDirectory: string;
}

const usage =
  'usage: run-nixos-checks.ts [--derivations <file>] [check…] | --from-derivations <file>\n';

const defaultVolume = 'cloud-nixos-checks-store';
const defaultKVMDevice = '/dev/kvm';

interface ChecksRun {
  readonly options: Readonly<RunNixOSChecksOptions>;
  readonly image: string;
  readonly volume: string;
  readonly kvmDevice: string;
}

export function runNixOSChecks(options: Readonly<RunNixOSChecksOptions>): Promise<number> {
  return withExitCode(options.printErr, async () => {
    const request = await readRequest(options.args);

    if (request === undefined) {
      options.printErr(usage);

      return 2;
    }

    const checksRun: ChecksRun = {
      options,
      image: await readNixImage(options.nixImagePath),
      volume: options.volume === '' ? defaultVolume : options.volume,
      kvmDevice: options.kvmDevice === '' ? defaultKVMDevice : options.kvmDevice,
    };

    return request.derivationsIn === undefined
      ? runChecks(checksRun, request)
      : runListedBuild(checksRun, request.derivationsIn);
  });
}

interface Request {
  // --from-derivations: builds the derivations that the file lists, from the store volume that
  // evaluated them, without evaluating the flake again
  readonly derivationsIn?: string;

  // --derivations: writes the checks' derivation paths to the file, sorted, and builds nothing
  readonly derivationsOut?: string;
  readonly checks: readonly string[];
}

async function readRequest(args: readonly string[]): Promise<Request | undefined> {
  const [flag, file = '', ...checks] = args;

  if (flag === '--derivations') {
    return file === '' ? undefined : { derivationsOut: file, checks };
  }

  if (flag === '--from-derivations') {
    const isFilled = await probeFilled(file);

    return args.length === 2 && isFilled ? { derivationsIn: file, checks } : undefined;
  }

  return { checks: args };
}

const nixCommand = ['nix', '--extra-experimental-features', 'nix-command flakes'];

// The checks read scripts/src/test-utils/shell beside nixos/, so the flake's source is the repo
// root and not nixos/ alone. The source is a snapshot of the files git tracks or does not ignore,
// so a local edit is tested before it is committed.
async function runChecks(checksRun: ChecksRun, request: Readonly<Request>): Promise<number> {
  const listed = await runAttachedOrExit(
    checksRun.options,
    ['git', 'rev-parse', '--show-toplevel'],
    { captureStdout: true },
  );

  const repo = listed.stdout.toString().replace(/\n+$/u, '');

  // no other user of a shared /tmp can read the snapshot or its tar in here
  const work = await mkdtemp(join(checksRun.options.tempDirectory, 'tmp.'));

  try {
    const snapshot = await writeSnapshot(checksRun.options, repo, work);

    return await runSnapshotChecks(checksRun, request, snapshot);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// Writes the snapshot into the work folder, and returns its own folder there.
async function writeSnapshot(
  options: Readonly<RunNixOSChecksOptions>,
  repo: string,
  work: string,
): Promise<string> {
  const listed = await runAttachedOrExit(
    options,
    [
      'git',
      '-C',
      repo,
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--deduplicate',
    ],
    { captureStdout: true },
  );

  const names = listed.stdout
    .toString()
    .split('\0')
    .filter((name) => name !== '');

  const present = await Promise.all(names.map((name) => probeEntry(join(repo, name))));

  const files = names.filter((_, index) => present[index] === true);
  const snapshot = join(work, 'snapshot');
  const archive = join(work, 'snapshot.tar');

  await mkdir(snapshot);

  await runAttachedOrExit(options, ['tar', '-C', repo, '--null', '-T', '-', '-cf', archive], {
    stdin: Buffer.from(files.map((name) => `${name}\0`).join('')),
  });

  await runAttachedOrExit(options, ['tar', '-C', snapshot, '-xf', archive]);
  await rm(archive);

  return snapshot;
}

// a symlink counts whether or not its target exists
async function probeEntry(path: string): Promise<boolean> {
  try {
    await lstat(path);

    return true;
  } catch {
    return false;
  }
}

// one evaluation held at most 1.9 GB, so four fit a 16 GB runner
const evaluationsAtOnce = 4;

// Each check is evaluated to its derivation in a container of its own, and the derivations are
// built in another: a nix keeps the heap of everything it evaluated until it exits, and one that
// evaluated every check ran out of the 7 GB cap.
async function runSnapshotChecks(
  checksRun: ChecksRun,
  request: Readonly<Request>,
  snapshot: string,
): Promise<number> {
  const isListing = request.checks.length === 0;

  if (isListing) {
    await pullNixImage(checksRun);
  }

  const checks = isListing ? await readCheckNames(checksRun, snapshot) : request.checks;
  const derivationsOut = request.derivationsOut;

  // an evaluation alone needs no KVM
  const canOpenKVM = await probeKVM(checksRun);

  const hasKVM = derivationsOut !== undefined || canOpenKVM;
  const missing = hasKVM ? [] : checks.filter((check) => isKVMCheck(check));
  const built = checks.filter((check) => !missing.includes(check));

  if (!isListing && built.length > 0) {
    await pullNixImage(checksRun);
  }

  const evaluated = await runConcurrently(built, evaluationsAtOnce, (check) =>
    readDerivations(checksRun, snapshot, check),
  );

  const derivations = evaluated.flat();

  if (derivationsOut !== undefined) {
    const sorted = derivations.toSorted((left, right) =>
      Buffer.compare(Buffer.from(left), Buffer.from(right)),
    );

    await writeFile(derivationsOut, sorted.map((derivation) => `${derivation}\n`).join(''));

    return 0;
  }

  if (built.length > 0) {
    const needsKVM = built.some((check) => isKVMCheck(check));
    const kvmArgs = needsKVM ? buildKVMArgs(checksRun) : [];

    await runBuild(checksRun, derivations, kvmArgs);
  }

  if (missing.length === 0) {
    return 0;
  }

  checksRun.options.printErr(
    formatMissingKVM(checksRun, `${missing.join(', ')} ${missing.length === 1 ? 'needs' : 'need'}`),
  );

  return 1;
}

// Before the first container, so a pull that Docker Hub fails is tried again, where a `docker run`
// would fail with it. Several evaluations start at once, and each would pull the image on its own.
async function pullNixImage(checksRun: ChecksRun): Promise<void> {
  await runAttachedOrExit(checksRun.options, [
    'bash',
    join(dirname(checksRun.options.nixImagePath), 'pull-nix-image.sh'),
  ]);
}

// Every check the flake declares, so a new one cannot be left out of the default run.
async function readCheckNames(checksRun: ChecksRun, snapshot: string): Promise<readonly string[]> {
  const evaluated = await runAttachedOrExit(
    checksRun.options,
    [
      ...buildSourceArgv(checksRun, snapshot),
      'eval',
      '--raw',
      'path:/src?dir=nixos#checks.x86_64-linux',
      '--apply',
      String.raw`checks: builtins.concatStringsSep "\n" (builtins.attrNames checks) + "\n"`,
    ],
    { captureStdout: true },
  );

  // an empty set of checks evaluates to one empty line, which names no check
  const names = evaluated.stdout
    .toString()
    .split('\n')
    .filter((name) => name !== '');

  if (names.length === 0) {
    throw new ExitError(1, 'run-nixos-checks: the flake declares no checks.x86_64-linux');
  }

  return names;
}

function buildSourceArgv(checksRun: ChecksRun, snapshot: string): readonly string[] {
  return [
    ...buildDockerArgv(checksRun),
    '-v',
    `${checksRun.volume}:/nix`,
    '-v',
    `${snapshot}:/src:ro`,
    '-w',
    '/src',
    checksRun.image,
    ...nixCommand,
  ];
}

function buildDockerArgv(checksRun: ChecksRun): readonly string[] {
  const cpus = checksRun.options.cpus;
  const memory = checksRun.options.memory;

  return [
    'docker',
    'run',
    '--rm',
    '--network',
    'host',
    ...(cpus === '' ? [] : ['--cpuset-cpus', cpus]),
    ...(memory === '' ? [] : ['--memory', memory, '--memory-swap', memory]),
  ];
}

// QEMU opens the device read-write, and falls back to emulation when it cannot.
async function probeKVM(checksRun: ChecksRun): Promise<boolean> {
  try {
    await access(checksRun.kvmDevice, constants.R_OK | constants.W_OK);

    return true;
  } catch {
    return false;
  }
}

// the checks that boot a NixOS VM; each fails itself if QEMU still falls back to emulation
const kvmChecks: ReadonlySet<string> = new Set([
  'impd-restore',
  'tank-cloud-unlock',
  'tank-cloud-host-secrets',
  'tank-cloud-rancher',
  'imp-dataset-key',
  'geoffcloud-no-pool',
  'network-policy',
  'imp-cpu-weight',
  'host-cgroup-cpu-vm',
  'impd-local-health-vm',
  'drift-check-vm',
  'public-front-vm',
  'atc-daemon-vm',
  'bridge-relays-vm',
  'agent-image-build-switch-vm',
  'disk-read-ahead-vm',
  'git-mirror-vm',
  'github-mirror-vm',
  'pc-backup-vm',
  'host-state-backup-vm',
  'home-copy-vm',
]);

function isKVMCheck(check: string): boolean {
  return kvmChecks.has(check) || check.startsWith('impd-restore-');
}

async function readDerivations(
  checksRun: ChecksRun,
  snapshot: string,
  check: string,
): Promise<readonly string[]> {
  const evaluated = await runAttachedOrExit(
    checksRun.options,
    [
      ...buildSourceArgv(checksRun, snapshot),
      'path-info',
      '--derivation',
      `path:/src?dir=nixos#checks.x86_64-linux.${check}`,
    ],
    { captureStdout: true },
  );

  return splitLines(evaluated.stdout.toString());
}

function splitLines(text: string): readonly string[] {
  return text.replace(/\n$/u, '').split('\n');
}

function buildKVMArgs(checksRun: ChecksRun): readonly string[] {
  return ['--device', `${checksRun.kvmDevice}:/dev/kvm`];
}

// Builds the derivations two at a time: each restore rehearsal boots a 2048 MB VM, so two of them
// fit in 7 GB beside Nix, where all four would not.
async function runBuild(
  checksRun: ChecksRun,
  derivations: readonly string[],
  dockerArgs: readonly string[],
): Promise<void> {
  const cache = checksRun.options.cache;

  const hasInfo = await probeFile(join(cache, 'nix-cache-info'));

  const hasCache = cache !== '' && hasInfo;

  await runAttachedOrExit(checksRun.options, [
    ...buildDockerArgv(checksRun),
    ...dockerArgs,
    ...(hasCache ? ['-v', `${cache}:/cache:ro`] : []),
    '-v',
    `${checksRun.volume}:/nix`,
    checksRun.image,
    ...nixCommand,
    ...(hasCache ? ['--option', 'extra-substituters', 'file:///cache?trusted=true'] : []),
    '--option',
    'system-features',
    'kvm nixos-test benchmark big-parallel uid-range',
    '--max-jobs',
    '2',
    'build',
    '--no-link',
    '-L',
    ...derivations.map((derivation) => `${derivation}^*`),
  ]);
}

function formatMissingKVM(checksRun: ChecksRun, whatNeedsIt: string): string {
  return `run-nixos-checks: ${checksRun.kvmDevice} is missing or not readable and writable; ${whatNeedsIt} KVM\n`;
}

async function runListedBuild(checksRun: ChecksRun, listPath: string): Promise<number> {
  const hasKVM = await probeKVM(checksRun);

  if (!hasKVM) {
    checksRun.options.printErr(formatMissingKVM(checksRun, '--from-derivations needs'));

    return 1;
  }

  const list = await readFile(listPath, 'utf8');

  await pullNixImage(checksRun);
  await runBuild(checksRun, splitLines(list), buildKVMArgs(checksRun));

  return 0;
}

if (import.meta.main) {
  process.exitCode = await withHeldSignals(runAttachedProcess, (runAttached) =>
    runNixOSChecks({
      args: process.argv.slice(2),
      nixImagePath: join(import.meta.dir, 'nix-image.sh'),
      volume: process.env['NIX_STORE_VOLUME'] ?? '',
      kvmDevice: process.env['KVM_DEVICE'] ?? '',
      cpus: process.env['NIXOS_CHECKS_CPUS'] ?? '',
      memory: process.env['NIXOS_CHECKS_MEMORY'] ?? '',
      cache: process.env['NIXOS_CHECKS_CACHE'] ?? '',
      tempDirectory: tmpdir(),
      runAttached,
      printOut: (text) => {
        process.stdout.write(text);
      },
      printErr: (text) => {
        process.stderr.write(text);
      },
    }),
  );
}
