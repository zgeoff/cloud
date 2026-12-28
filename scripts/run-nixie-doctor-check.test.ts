import { expect, mock, onTestFinished, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { toSettledResult } from '@zgeoff/std';
import { createFakeClock, runClockUntil } from '@zgeoff/testing/clock';
import { findJSONField } from './find-json-field.ts';
import { runNixieDoctorCheck } from './run-nixie-doctor-check.ts';
import type { Runner } from './run-process.ts';
import { buildStubKubectlToken } from './src/test-utils/build-stub-kubectl-token.ts';
import { buildStubNixieContainer } from './src/test-utils/build-stub-nixie-container.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'run-nixie-doctor-check-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  const stackConfigPath = join(directory, 'Pulumi.prod.yaml');
  const pinTablePath = join(directory, 'pins.json');
  const workDir = join(directory, 'runner-temp', 'nixie-doctor');
  const adminKubeconfig = join(directory, 'runner-temp', 'k3s-kubeconfig');
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();
  const clock = createFakeClock();

  await writeFile(
    stackConfigPath,
    'config:\n  geoff-cloud:nixie:\n    image: ghcr.io/zgeoff/nixie:0.74.0@sha256:456a48906e5ae0c444d84860057ad59e52a90ba485eceb64ea9437474372db6f\n',
  );

  const digest = `sha256:${'3'.repeat(64)}`;

  await appendFile(
    stackConfigPath,
    [
      '    phase: v2',
      `    backupImage: ghcr.io/zgeoff/nixie-backup:0.74.0@${digest}`,
      `    codeImage: ghcr.io/zgeoff/nixie-code:0.74.0@${digest}`,
      `    computerImage: ghcr.io/zgeoff/nixie-computer:0.74.0@${digest}`,
      `    drawImage: ghcr.io/zgeoff/nixie-render:0.74.0@${digest}`,
      `    modelGuestImage: oven/bun:1.5.0-slim@${digest}`,
    ].join('\n'),
  );

  await writeFile(
    pinTablePath,
    JSON.stringify({
      nixie: {
        version: '0.74.0',
        commit: 'a'.repeat(40),
        digest: 'sha256:456a48906e5ae0c444d84860057ad59e52a90ba485eceb64ea9437474372db6f',
      },
    }),
  );

  const checkWith = (run: Runner, readTextFile: (path: string) => Promise<string>) =>
    runNixieDoctorCheck({
      run,
      stackConfigPath,
      pinTablePath,
      adminKubeconfig,
      workDir,
      imageContext: 'images/nixie-doctor',
      readTextFile,
      kubectlPath: '/usr/local/bin/kubectl',
      user: '1001:118',
      path: '/usr/bin:/bin',
      home: '/runner/home',
      printOut,
      printErr,
      clock,
    });

  return {
    stackConfigPath,
    pinTablePath,
    workDir,
    adminKubeconfig,
    printOut,
    printErr,
    clock,

    // reads the doctor's own Dockerfile unless a test passes a reader, and steps the clock through
    // each wait between the doctor's tries until the check ends
    check: async (run: Runner, readTextFile = (path: string) => readFile(path, 'utf8')) => {
      let isSettled = false;
      const checking = checkWith(run, readTextFile);

      // settles without rejecting, so a check that throws while the clock steps is still awaited
      const settling = (async () => {
        await toSettledResult(checking);

        isSettled = true;
      })();

      await runClockUntil(clock, () => isSettled, { maxMs: 600_000 });
      await settling;

      return checking;
    },
  };
}

test.each([
  { exitCode: 0, doctorRuns: 1 },
  { exitCode: 1, doctorRuns: 3 },
])('it runs doctor from a checkout that matches the release pin %j', async (fixture) => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({ doctor: { exitCode: fixture.exitCode } });
  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const result = await ctx.check(runner.run);

  expect({
    result,
    environment: runner.calls
      .flatMap((call) => call.argv)
      .filter((arg) => arg.startsWith('NIXIE_PROD_')),
    verify: runner.calls
      .filter((call) => call.argv.includes('verify'))
      .map((call) => call.argv.slice(-3)),
  }).toStrictEqual({
    result: fixture.exitCode,
    environment: ['NIXIE_PROD_KUBECONFIG=/kube/config', 'NIXIE_PROD_VERSION=0.74.0'],
    verify: [
      ['attach', '--target', 'prod'],
      ...Array.from({ length: fixture.doctorRuns }, () => ['doctor', '--target', 'prod']),
      ['detach', '--target', 'prod'],
    ],
  });
});

test('it fails before it mints a token when the checkout is not the commit the release pins', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({});

  const runner = buildStubRunner(
    (call) =>
      call.argv[0] === 'git' && call.argv.slice(-2).join(' ') === 'rev-parse HEAD'
        ? { stdout: `${'b'.repeat(40)}\n` }
        : undefined,
    kubectl.handler,
    docker.handler,
  );

  const result = await ctx.check(runner.run);

  expect({
    result,
    tools: runner.calls.map((call) => call.argv[0]),
    err: ctx.printErr.mock.calls,
  }).toStrictEqual({
    result: 1,
    tools: expect.toSatisfy((tools: readonly string[]) => !tools.includes('kubectl')),
    err: [['run-nixie-doctor-check: v2 checkout or image differs from the release pin\n']],
  });
});

test("it tries the doctor again after nixie's next health round, and passes when a later try passes", async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({
    doctorTries: [
      { exitCode: 1, stdout: '{"ok":false,"try":1}\n', stderr: 'prod-health failed\n' },
      { exitCode: 1, stdout: '{"ok":false,"try":2}\n' },
      { stdout: '{"ok":true,"try":3}\n' },
    ],
  });

  // the fake clock ends a wait only when it reaches the wait's end, so a try that starts at a later
  // time started after its wait ended
  const started: { isDoctor: boolean; atMs: number }[] = [];

  const runner = buildStubRunner(
    (call) => {
      started.push({ isDoctor: call.argv.includes('doctor'), atMs: ctx.clock.now() });
    },
    kubectl.handler,
    docker.handler,
  );

  const exitCode = await ctx.check(runner.run);

  expect({
    exitCode,
    out: ctx.printOut.mock.calls.slice(2),
    err: ctx.printErr.mock.calls,
    delays: ctx.clock.delays,
    doctorStartsAtMs: started.filter((call) => call.isDoctor).map((call) => call.atMs),
  }).toStrictEqual({
    exitCode: 0,
    out: [
      ['{"ok":false,"try":1}\n'],
      ['{"ok":false,"try":2}\n'],
      ['{"ok":true,"try":3}\n'],
      ['nixie prod doctor passed\n'],
    ],
    err: [
      [
        "run-nixie-doctor-check: nixie's prod doctor exited 1 on try 1 of 3; trying again in 45 s, after nixie's next health round\nprod-health failed\n",
      ],
      [
        "run-nixie-doctor-check: nixie's prod doctor exited 1 on try 2 of 3; trying again in 45 s, after nixie's next health round\n",
      ],
    ],
    delays: [45_000, 45_000],
    doctorStartsAtMs: [0, 45_000, 90_000],
  });
});

test('it stops at the first try of the doctor that passes, and waits no more', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({
    doctorTries: [{ exitCode: 1, stdout: '{"ok":false}\n' }, { stdout: '{"ok":true}\n' }],
  });

  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  expect({
    exitCode,
    delays: ctx.clock.delays,
    doctorRuns: runner.calls.filter((call) => call.argv.includes('doctor')).length,
  }).toStrictEqual({ exitCode: 0, delays: [45_000], doctorRuns: 2 });
});

test("it runs the pinned release's prod doctor in a container, as nixie-verify with a 15-minute token", async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({ doctor: { stdout: '{"ok":true}\n' } });
  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  const nixie = join(ctx.workDir, 'nixie');
  const kube = join(ctx.workDir, 'kube');
  const env = { PATH: '/usr/bin:/bin', HOME: '/runner/home' };

  expect({ exitCode, out: ctx.printOut.mock.calls, err: ctx.printErr.mock.calls }).toStrictEqual({
    exitCode: 0,
    out: [
      [
        "the doctor's container resolves the API's host to 100.64.0.10 from its /etc/hosts, the runner's resolver's answer\n",
      ],
      ['::add-mask::fake-token-for-tests\n'],
      ['{"ok":true}\n'],
      ['nixie prod doctor passed\n'],
    ],
    err: [],
  });

  expect(runner.calls.map((call) => ({ argv: call.argv, env: call.options.env }))).toStrictEqual([
    {
      argv: [
        'git',
        '-c',
        'advice.detachedHead=false',
        'clone',
        '--quiet',
        '--depth',
        '1',
        '--branch',
        'v0.74.0',
        'https://github.com/zgeoff/nixie.git',
        nixie,
      ],
      env,
    },
    { argv: ['git', '-C', nixie, 'switch', '--quiet', '--create', 'main'], env },
    {
      argv: [
        'bash',
        join(import.meta.dir, 'pull-image.sh'),
        '-i',
        'oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8',
      ],
      env,
    },
    {
      argv: [
        'docker',
        'build',
        '--quiet',
        '--tag',
        'nixie-doctor-check:local',
        'images/nixie-doctor',
      ],
      env,
    },
    { argv: ['git', '-C', nixie, 'rev-parse', 'HEAD'], env },
    {
      argv: [
        'kubectl',
        '--kubeconfig',
        ctx.adminKubeconfig,
        'config',
        'view',
        '--minify',
        '--flatten',
        '--output',
        String.raw`jsonpath={.clusters[0].cluster.server}{"\n"}{.clusters[0].cluster.certificate-authority-data}`,
      ],
      env: undefined,
    },
    { argv: ['getent', 'ahostsv4', 'cluster.example.test'], env },
    {
      argv: [
        'docker',
        'run',
        '--detach',
        '--name',
        'nixie-doctor-check',
        '--network',
        'host',
        '--add-host',
        'cluster.example.test:100.64.0.10',
        '--read-only',
        '--tmpfs',
        '/tmp',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--user',
        '1001:118',
        '--env',
        'HOME=/tmp',
        '--env',
        'NIXIE_PROD_KUBECONFIG=/kube/config',
        '--env',
        'NIXIE_PROD_VERSION=0.74.0',
        '--volume',
        `${nixie}:/nixie`,
        '--volume',
        `${kube}:/kube:ro`,
        '--volume',
        '/usr/local/bin/kubectl:/usr/local/bin/kubectl:ro',
        '--workdir',
        '/nixie',
        'nixie-doctor-check:local',
        'sleep',
        'infinity',
      ],
      env,
    },
    {
      argv: [
        'docker',
        'exec',
        'nixie-doctor-check',
        'getent',
        '-s',
        'files',
        'hosts',
        'cluster.example.test',
      ],
      env,
    },
    { argv: ['docker', 'exec', 'nixie-doctor-check', 'bun', '--version'], env },
    {
      argv: [
        'docker',
        'exec',
        'nixie-doctor-check',
        'bun',
        'install',
        '--frozen-lockfile',
        '--ignore-scripts',
      ],
      env,
    },
    {
      argv: [
        'kubectl',
        '--kubeconfig',
        ctx.adminKubeconfig,
        'config',
        'view',
        '--minify',
        '--flatten',
        '--output',
        String.raw`jsonpath={.clusters[0].cluster.server}{"\n"}{.clusters[0].cluster.certificate-authority-data}`,
      ],
      env: undefined,
    },
    {
      argv: [
        'kubectl',
        '--kubeconfig',
        ctx.adminKubeconfig,
        '--namespace',
        'nixie',
        'create',
        'token',
        'nixie-verify',
        '--duration=15m',
        '--output',
        'json',
      ],
      env: undefined,
    },
    {
      argv: [
        'docker',
        'exec',
        'nixie-doctor-check',
        'bun',
        'run',
        '--silent',
        'verify',
        'attach',
        '--target',
        'prod',
      ],
      env,
    },
    {
      argv: [
        'docker',
        'exec',
        'nixie-doctor-check',
        'bun',
        'run',
        '--silent',
        'verify',
        'doctor',
        '--target',
        'prod',
      ],
      env,
    },
    {
      argv: [
        'docker',
        'exec',
        'nixie-doctor-check',
        'bun',
        'run',
        '--silent',
        'verify',
        'detach',
        '--target',
        'prod',
      ],
      env,
    },
    { argv: ['docker', 'rm', '--force', 'nixie-doctor-check'], env },
  ]);
});

test('it gives the container no mount that holds the admin kubeconfig, and no environment but its own three', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const runner = buildStubRunner(kubectl.handler, buildStubNixieContainer({}).handler);

  await ctx.check(runner.run);

  const dockerCalls = runner.calls.filter((call) => call.argv[0] === 'docker');
  const started = dockerCalls.find((call) => call.argv[1] === 'run')?.argv ?? [];
  const valuesOf = (flag: string) => started.filter((_, index) => started[index - 1] === flag);
  const mountSources = valuesOf('--volume').map((volume) => volume.split(':')[0] ?? '');

  expect({
    mountSources,
    mountsHoldingTheAdminKubeconfig: mountSources.filter((source) =>
      ctx.adminKubeconfig.startsWith(source),
    ),
    environment: valuesOf('--env'),
    otherEnvironmentFlags: started.filter(
      (arg) => arg === '-e' || arg === '-v' || arg.startsWith('--env-file') || arg === '--mount',
    ),

    // `docker exec --env` or `-e` would add a variable after the start
    execEnvironment: dockerCalls
      .filter((call) => call.argv[1] === 'exec')
      .flatMap((call) => call.argv.filter((arg) => arg.startsWith('--env') || arg === '-e')),
  }).toStrictEqual({
    mountSources: [join(ctx.workDir, 'nixie'), join(ctx.workDir, 'kube'), '/usr/local/bin/kubectl'],
    mountsHoldingTheAdminKubeconfig: [],
    environment: ['HOME=/tmp', 'NIXIE_PROD_KUBECONFIG=/kube/config', 'NIXIE_PROD_VERSION=0.74.0'],
    otherEnvironmentFlags: [],
    execEnvironment: [],
  });
});

test('it keeps the token out of every argv and every environment, and gives it to the container only as a file', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({});
  const runner = buildStubRunner(kubectl.handler, docker.handler);

  await ctx.check(runner.run);

  expect({
    leaks: runner.calls.filter((call) =>
      JSON.stringify([call.argv, call.options.env ?? {}]).includes('fake-token-for-tests'),
    ),
    kubeconfigs: docker.kubeconfigs.map((read) => ({
      mode: read.mode,
      users: findJSONField(Bun.YAML.parse(read.text), 'users'),
    })),
    left: existsSync(join(ctx.workDir, 'kube')),
  }).toStrictEqual({
    leaks: [],
    kubeconfigs: [
      { mode: 0o600, users: [{ name: 'nixie-verify', user: { token: 'fake-token-for-tests' } }] },
    ],
    left: false,
  });
});

test('it fails, prints every try of the doctor, still detaches and removes the container when a check fails on each try', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({ doctor: { exitCode: 1, stdout: '{"ok":false}\n' } });
  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  expect({
    exitCode,
    out: ctx.printOut.mock.calls,
    err: ctx.printErr.mock.calls,
    lastTwo: runner.calls.slice(-2).map((call) => call.argv.slice(-3)),
    left: existsSync(join(ctx.workDir, 'kube')),
  }).toStrictEqual({
    exitCode: 1,
    out: [
      [
        "the doctor's container resolves the API's host to 100.64.0.10 from its /etc/hosts, the runner's resolver's answer\n",
      ],
      ['::add-mask::fake-token-for-tests\n'],
      ['{"ok":false}\n'],
      ['{"ok":false}\n'],
      ['{"ok":false}\n'],
    ],
    err: [
      [
        "run-nixie-doctor-check: nixie's prod doctor exited 1 on try 1 of 3; trying again in 45 s, after nixie's next health round\n",
      ],
      [
        "run-nixie-doctor-check: nixie's prod doctor exited 1 on try 2 of 3; trying again in 45 s, after nixie's next health round\n",
      ],
      ["run-nixie-doctor-check: nixie's prod doctor exited 1; its results are above\n"],
    ],
    lastTwo: [
      ['detach', '--target', 'prod'],
      ['rm', '--force', 'nixie-doctor-check'],
    ],
    left: false,
  });
});

test('it fails when the doctor passes but detach fails', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({
    doctor: { stdout: '{"ok":true}\n' },
    detach: { exitCode: 1, stdout: '{"ok":false,"command":"detach"}\n' },
  });

  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  expect({ exitCode, err: ctx.printErr.mock.calls }).toStrictEqual({
    exitCode: 1,
    err: [
      ['run-nixie-doctor-check: bun verify detach exited 1: {"ok":false,"command":"detach"}\n'],
    ],
  });
});

test('it fails when the doctor outlives its timeout, even when it then exits 0', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({ doctor: { timedOut: true, stdout: '{"ok":true}\n' } });
  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  expect({ exitCode, err: ctx.printErr.mock.calls }).toStrictEqual({
    exitCode: 1,
    err: [
      [
        "run-nixie-doctor-check: nixie's prod doctor exited 124 on try 1 of 3; trying again in 45 s, after nixie's next health round\n",
      ],
      [
        "run-nixie-doctor-check: nixie's prod doctor exited 124 on try 2 of 3; trying again in 45 s, after nixie's next health round\n",
      ],
      ["run-nixie-doctor-check: nixie's prod doctor exited 124; its results are above\n"],
    ],
  });
});

test('it gives each call to git, the pull and docker a SIGKILL after its timeout', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const runner = buildStubRunner(kubectl.handler, buildStubNixieContainer({}).handler);
  const stops: string[] = [];

  await ctx.check((argv, options) => {
    stops.push(`${argv[0] ?? ''} ${options?.forceStop === undefined ? 'none' : 'SIGKILL'}`);

    return runner.run(argv, options);
  });

  expect(stops).toStrictEqual([
    'git SIGKILL',
    'git SIGKILL',
    'bash SIGKILL',
    'docker SIGKILL',
    'git SIGKILL',
    'kubectl SIGKILL',
    'getent SIGKILL',
    'docker SIGKILL',
    'docker SIGKILL',
    'docker SIGKILL',
    'docker SIGKILL',
    'kubectl SIGKILL',
    'kubectl SIGKILL',
    'docker SIGKILL',
    'docker SIGKILL',
    'docker SIGKILL',
    'docker SIGKILL',
  ]);
});

test('it fails when the container outlives its removal, even after the doctor passed', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({
    remove: {
      exitCode: 1,
      stderr: 'Error response from daemon: cannot remove container "nixie-doctor-check"\n',
    },
  });

  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  expect({ exitCode, err: ctx.printErr.mock.calls }).toStrictEqual({
    exitCode: 1,
    err: [
      [
        'run-nixie-doctor-check: could not remove the doctor\'s container (exit 1): Error response from daemon: cannot remove container "nixie-doctor-check"\n',
      ],
    ],
  });
});

test('it removes the container and the kubeconfig folder when a step throws, then throws on', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const kube = join(ctx.workDir, 'kube');

  // the folder goes before the mint, so the kubeconfig's write throws ENOENT
  const runner = buildStubRunner(async (call) => {
    if (call.argv.includes('create')) {
      await rm(kube, { recursive: true });
    }

    return kubectl.handler(call);
  }, buildStubNixieContainer({}).handler);

  const thrown = await ctx.check(runner.run).catch((error: unknown) => error);

  expect({
    thrown: thrown instanceof Error && 'code' in thrown ? thrown.code : thrown,
    last: runner.calls.at(-1)?.argv,
    left: existsSync(kube),
  }).toStrictEqual({
    thrown: 'ENOENT',
    last: ['docker', 'rm', '--force', 'nixie-doctor-check'],
    left: false,
  });
});

test("it removes the container and mints no token when the image's Bun differs from nixie's", async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({ bunVersion: '1.5.0', imageBunVersion: '1.4.4' });
  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  expect({
    exitCode,
    err: ctx.printErr.mock.calls,
    durations: kubectl.durations,
    last: runner.calls.at(-1)?.argv,
  }).toStrictEqual({
    exitCode: 1,
    err: [
      [
        "run-nixie-doctor-check: nixie v0.74.0 wants Bun 1.5.0, and the doctor's image has Bun 1.4.4; move images/nixie-doctor/Dockerfile to it\n",
      ],
    ],
    durations: [],
    last: ['docker', 'rm', '--force', 'nixie-doctor-check'],
  });
});

test('it never reads the admin kubeconfig through a .bun-version that links to it', async () => {
  const ctx = await setupTest();

  await mkdir(dirname(ctx.adminKubeconfig), { recursive: true });
  await writeFile(ctx.adminKubeconfig, 'users:\n- user:\n    token: fake-admin-token-for-tests\n');

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({ bunVersionLinksTo: ctx.adminKubeconfig });
  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  const printed = JSON.stringify([ctx.printOut.mock.calls, ctx.printErr.mock.calls]);

  expect({
    exitCode,
    leaked: printed.includes('fake-admin-token-for-tests'),
    durations: kubectl.durations,
    last: runner.calls.at(-1)?.argv,
  }).toStrictEqual({
    exitCode: 1,
    leaked: false,
    durations: [],
    last: ['docker', 'rm', '--force', 'nixie-doctor-check'],
  });
});

test('it fails before it mints a token when the pinned release has no tag', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  // git's answer to a clone of a branch or tag that the remote lacks
  const docker = buildStubNixieContainer({
    clone: {
      exitCode: 128,
      stderr:
        'warning: Could not find remote branch v0.74.0 to clone.\nfatal: Remote branch v0.74.0 not found in upstream origin\n',
    },
  });

  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  expect({ exitCode, err: ctx.printErr.mock.calls, durations: kubectl.durations }).toStrictEqual({
    exitCode: 1,
    err: [
      [
        'run-nixie-doctor-check: could not check out nixie v0.74.0 (exit 128): warning: Could not find remote branch v0.74.0 to clone.\nfatal: Remote branch v0.74.0 not found in upstream origin\n',
      ],
    ],
    durations: [],
  });
});

test('it runs nothing for a doctor Dockerfile with no FROM line, and names the file', async () => {
  const ctx = await setupTest();

  const runner = buildStubRunner(buildStubNixieContainer({}).handler);

  const exitCode = await ctx.check(runner.run, () => Promise.resolve('RUN true\n'));

  expect({
    exitCode,
    err: ctx.printErr.mock.calls,
    calls: runner.calls.map((call) => call.argv),
  }).toStrictEqual({
    exitCode: 1,
    err: [
      [
        'run-nixie-doctor-check: images/nixie-doctor/Dockerfile names no base image in a FROM line\n',
      ],
    ],
    calls: [],
  });
});

// the pull script tries a pull that the registry fails again itself, so this is its last pull's
// failure, in docker 29.8.2's form (checked 2026-12-27) with Main run 52049451390's i/o timeout
test('it builds nothing and mints no token when the pull of the base fails', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const digest = 'sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8';

  const pullError =
    `Error response from daemon: failed to resolve reference "docker.io/oven/bun:1.5.0@${digest}": ` +
    `failed to do request: Head "https://registry-1.docker.io/v2/oven/bun/manifests/${digest}": ` +
    'dial tcp 184.195.94.126:443: i/o timeout\n';

  const docker = buildStubNixieContainer({ pull: { exitCode: 1, stderr: pullError } });
  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  expect({
    exitCode,
    err: ctx.printErr.mock.calls,
    tools: runner.calls.map((call) => call.argv[0]),
    durations: kubectl.durations,
  }).toStrictEqual({
    exitCode: 1,
    err: [
      [`run-nixie-doctor-check: could not pull the doctor's base image (exit 1): ${pullError}`],
    ],
    tools: ['git', 'git', 'bash'],
    durations: [],
  });
});

test("it fails before it starts the container when the runner's resolver has no address for the API's host", async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  // getent's exit for a name no source knows
  const docker = buildStubNixieContainer({ runnerLookup: { exitCode: 2 } });
  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  expect({
    exitCode,
    err: ctx.printErr.mock.calls,
    started: runner.calls.filter((call) => call.argv[1] === 'run' && call.argv[0] === 'docker'),
    durations: kubectl.durations,
  }).toStrictEqual({
    exitCode: 1,
    err: [
      [
        "run-nixie-doctor-check: the runner's resolver has no IPv4 address for the API's host (getent exit 2)\n",
      ],
    ],
    started: [],
    durations: [],
  });
});

test("it fails, mints no token and removes the container when the container's /etc/hosts lacks the runner's address", async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({ containerLookup: { exitCode: 2 } });
  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  expect({
    exitCode,
    err: ctx.printErr.mock.calls,
    durations: kubectl.durations,
    last: runner.calls.at(-1)?.argv,
  }).toStrictEqual({
    exitCode: 1,
    err: [
      [
        "run-nixie-doctor-check: the doctor's container finds the API's host at no address in its /etc/hosts (getent exit 2), and the runner's resolver gave 100.64.0.10\n",
      ],
    ],
    durations: [],
    last: ['docker', 'rm', '--force', 'nixie-doctor-check'],
  });
});

test("it fails and mints no token when the container's lookup prints the address but outlives its timeout", async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({
    containerLookup: { timedOut: true, stdout: '100.64.0.10     cluster.example.test\n' },
  });

  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  expect({ exitCode, err: ctx.printErr.mock.calls, durations: kubectl.durations }).toStrictEqual({
    exitCode: 1,
    err: [
      [
        "run-nixie-doctor-check: the doctor's container finds the API's host at no address in its /etc/hosts (getent exit 124), and the runner's resolver gave 100.64.0.10\n",
      ],
    ],
    durations: [],
  });
});

test.each([
  { failure: 'none', runnerLookup: undefined, containerLookup: undefined },
  { failure: "the runner's lookup", runnerLookup: { exitCode: 2 }, containerLookup: undefined },
  { failure: "the container's lookup", runnerLookup: undefined, containerLookup: { exitCode: 2 } },
])("it never prints the API's host name when $failure fails", async (row) => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://api.private-tailnet.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const docker = buildStubNixieContainer({
    ...(row.runnerLookup === undefined ? {} : { runnerLookup: row.runnerLookup }),
    ...(row.containerLookup === undefined ? {} : { containerLookup: row.containerLookup }),
    doctor: { stdout: '{"ok":true}\n' },
  });

  const runner = buildStubRunner(kubectl.handler, docker.handler);

  await ctx.check(runner.run);

  const printed = JSON.stringify([ctx.printOut.mock.calls, ctx.printErr.mock.calls]);

  expect(printed).not.toContain('private-tailnet');
});

test('it fails before the doctor runs, and removes the container, when kubectl mints no token', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  const runner = buildStubRunner(kubectl.handler, buildStubNixieContainer({}).handler);

  const exitCode = await ctx.check(runner.run);

  expect({
    exitCode,
    err: ctx.printErr.mock.calls,
    verifyCalls: runner.calls.filter((call) => call.argv.includes('verify')),
    last: runner.calls.at(-1)?.argv,
  }).toStrictEqual({
    exitCode: 1,
    err: [
      [
        'run-nixie-doctor-check: kubectl minted no token for nixie-verify (exit 1): error: failed to create token: serviceaccounts "nixie-verify" not found\n',
      ],
    ],
    verifyCalls: [],
    last: ['docker', 'rm', '--force', 'nixie-doctor-check'],
  });
});

test('it fails without running the doctor when attach fails', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlToken({
    adminKubeconfig: ctx.adminKubeconfig,
    server: 'https://cluster.example.test:6443',
    certificateAuthorityData: 'Y2EtZm9yLXRlc3Rz',
    token: 'fake-token-for-tests',
    nowMs: Date.parse('2026-11-15T06:00:00Z'),
  });

  // the verify CLI's answer in a release with no prod target
  const docker = buildStubNixieContainer({
    attach: {
      exitCode: 2,
      stdout:
        '{"wringer":1,"ok":false,"command":"attach","error":{"code":"usage","message":"The repo has no target named prod."}}\n',
    },
  });

  const runner = buildStubRunner(kubectl.handler, docker.handler);

  const exitCode = await ctx.check(runner.run);

  expect({
    exitCode,
    err: ctx.printErr.mock.calls,
    doctors: docker.kubeconfigs.length,
    left: existsSync(join(ctx.workDir, 'kube')),
  }).toStrictEqual({
    exitCode: 1,
    err: [
      [
        'run-nixie-doctor-check: bun verify attach exited 2: {"wringer":1,"ok":false,"command":"attach","error":{"code":"usage","message":"The repo has no target named prod."}}\n',
      ],
    ],
    doctors: 0,
    left: false,
  });
});

test('it fails with no call when the stack config pins no nixie version', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.stackConfigPath,
    'config:\n  geoff-cloud:nixie:\n    image: ghcr.io/zgeoff/nixie:latest\n',
  );

  const runner = buildStubRunner();

  const exitCode = await ctx.check(runner.run);

  expect({ exitCode, err: ctx.printErr.mock.calls, calls: runner.calls }).toStrictEqual({
    exitCode: 1,
    err: [[`run-nixie-doctor-check: ${ctx.stackConfigPath} pins no nixie image with a version\n`]],
    calls: [],
  });
});
