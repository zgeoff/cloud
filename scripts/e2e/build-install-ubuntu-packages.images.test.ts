// The step run by the image's real apt, against a stand-in for the archive hosts. The host builds
// the stand-in's suites, so it needs dpkg-deb. apt's stdout is its progress, whose order changes
// between runs, so no case compares it. Run it through `bun run test:agent-image`.
import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { createRunID } from '../src/test-utils/create-run-id.ts';
import { createStubAptSuite } from '../src/test-utils/create-stub-apt-suite.ts';
import { readRequiredEnv } from '../src/test-utils/read-required-env.ts';
import { registerDockerCleanup } from '../src/test-utils/register-docker-cleanup.ts';
import { runChecked } from '../src/test-utils/run-checked.ts';

// one container with no network, where the three archive hosts resolve to a stand-in on its own
// loopback, the sleep stand-in records each wait, and apt allows the unsigned suites. Docker's
// source, which the container cannot reach, goes.
async function setupTest() {
  const image = readRequiredEnv('AGENT_IMAGE', 'bun run test:agent-image');
  const container = `install-ubuntu-packages-${createRunID()}`;
  const tree = createTempDir('install-ubuntu-packages-').path;
  const repo = join(import.meta.dir, '../..');
  const snapshot = 'http://snapshot.ubuntu.com/ubuntu/20260101T000000Z/';

  registerDockerCleanup({ containers: [container] });

  const release = await runChecked([
    'docker',
    'run',
    '--rm',
    '--network',
    'none',
    '--entrypoint',
    'sed',
    image,
    '-n',
    's/^VERSION_CODENAME=//p',
    '/etc/os-release',
  ]);

  await mkdir(join(tree, 'archive'));
  await writeFile(join(tree, 'faults'), '');
  await runChecked(['chmod', '-R', 'a+rX', tree]);

  await runChecked([
    'docker',
    'run',
    '-d',
    '--name',
    container,
    '--network',
    'none',
    '--add-host',
    'archive.ubuntu.com:127.0.0.1',
    '--add-host',
    'security.ubuntu.com:127.0.0.1',
    '--add-host',
    'snapshot.ubuntu.com:127.0.0.1',
    '-v',
    `${repo}:/repo:ro`,
    '-v',
    `${tree}:/case:ro`,
    '--entrypoint',
    'sleep',
    image,
    'infinity',
  ]);

  const runInContainer = (...command: readonly string[]) =>
    runChecked(['docker', 'exec', container, ...command]);

  await runInContainer(
    'bash',
    '-c',
    `set -e
    mkdir /run/clock
    printf "%s\\n" "#!/bin/sh" "echo \\"\\$1\\" >> /run/clock/pauses" > /run/clock/sleep
    chmod +x /run/clock/sleep
    rm /etc/apt/sources.list.d/docker.list
    mkdir /run/stub && ln -s /case/archive /run/stub/root && ln -s /case/faults /run/stub/faults
    printf "%s\\n" "Acquire::AllowInsecureRepositories \\"true\\";" \\
      "APT::Get::AllowUnauthenticated \\"true\\";" > /etc/apt/apt.conf.d/99-stub-archive`,
  );

  return {
    codename: release.stdout.trim(),
    live: join(tree, 'archive/ubuntu'),
    frozen: join(tree, 'archive/ubuntu/20260101T000000Z'),
    runInContainer,
    writeFaults: (line: string) => writeFile(join(tree, 'faults'), `${line}\n`),

    // starts the stand-in on the container's loopback port 80, and returns once it listens
    startArchive: async () => {
      // the files the case wrote, readable through the read-only mount
      await runChecked(['chmod', '-R', 'a+rX', tree]);

      await runChecked([
        'docker',
        'exec',
        '-d',
        container,
        'sh',
        '-c',
        'exec bun /repo/scripts/src/test-utils/start-stub-apt-archive.ts /run/stub 80 > /run/stub/log 2>&1',
      ]);

      await waitFor(() => runInContainer('grep', '-q', '^listening ', '/run/stub/log'), {
        label: 'the apt archive stand-in to listen',
        timeoutMs: 30_000,
      });
    },

    // the step, as the Dockerfile's build runs it; its stderr without apt's warning for each
    // unsigned suite
    runStep: async (...packages: readonly string[]) => {
      const result = await run([
        'docker',
        'exec',
        '-e',
        'PATH=/run/clock:/usr/sbin:/usr/bin:/sbin:/bin',
        '-e',
        'DEBIAN_FRONTEND=noninteractive',
        container,
        '/repo/images/agent/sbin/install-ubuntu-packages',
        snapshot,
        ...packages,
      ]);

      return {
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr.replaceAll(/^W: The repository .* is not signed\.\n/gmu, ''),
      };
    },
  };
}

test('it installs a pin that the live archive replaced as the snapshot holds it', async () => {
  const ctx = await setupTest();

  for (const suite of [ctx.codename, `${ctx.codename}-backports`, `${ctx.codename}-security`]) {
    await createStubAptSuite(ctx.live, suite);
    await createStubAptSuite(ctx.frozen, suite);
  }

  await createStubAptSuite(ctx.live, `${ctx.codename}-updates`, 'cloud-stub=1.0-2');
  await createStubAptSuite(ctx.frozen, `${ctx.codename}-updates`, 'cloud-stub=1.0-1');

  await ctx.startArchive();

  const result = await ctx.runStep('cloud-stub=1.0-1');

  expect(result).toStrictEqual({ exitCode: 0, stdout: expect.toBeString(), stderr: '' });

  const installed = await ctx.runInContainer('dpkg-query', '-W', 'cloud-stub');
  const requests = await ctx.runInContainer('grep', ' /ubuntu/[^d]*pool/', '/run/stub/requests');

  expect(installed.stdout).toBe('cloud-stub\t1.0-1\n');

  expect(requests.stdout).toBe(
    '200 snapshot.ubuntu.com /ubuntu/20260101T000000Z/pool/main/cloud-stub_1.0-1_all.deb\n',
  );
});

test('it resolves an unpinned dependency as the snapshot holds it when the live archive has a newer one', async () => {
  const ctx = await setupTest();

  for (const suite of [ctx.codename, `${ctx.codename}-backports`, `${ctx.codename}-security`]) {
    await createStubAptSuite(ctx.live, suite);
    await createStubAptSuite(ctx.frozen, suite);
  }

  await createStubAptSuite(
    ctx.live,
    `${ctx.codename}-updates`,
    'cloud-stub=1.0-1/cloud-stub-lib',
    'cloud-stub-lib=2.0-2',
  );

  await createStubAptSuite(
    ctx.frozen,
    `${ctx.codename}-updates`,
    'cloud-stub=1.0-1/cloud-stub-lib',
    'cloud-stub-lib=2.0-1',
  );

  await ctx.startArchive();

  const result = await ctx.runStep('cloud-stub=1.0-1');

  expect(result).toStrictEqual({ exitCode: 0, stdout: expect.toBeString(), stderr: '' });

  const installed = await ctx.runInContainer('dpkg-query', '-W', 'cloud-stub', 'cloud-stub-lib');

  expect(installed.stdout).toBe('cloud-stub\t1.0-1\ncloud-stub-lib\t2.0-1\n');
});

test('it fetches a file from the live archive first', async () => {
  const ctx = await setupTest();

  for (const suite of [ctx.codename, `${ctx.codename}-backports`, `${ctx.codename}-security`]) {
    await createStubAptSuite(ctx.live, suite);
    await createStubAptSuite(ctx.frozen, suite);
  }

  await createStubAptSuite(ctx.live, `${ctx.codename}-updates`, 'cloud-stub=1.0-1');
  await createStubAptSuite(ctx.frozen, `${ctx.codename}-updates`, 'cloud-stub=1.0-1');

  await ctx.startArchive();

  const result = await ctx.runStep('cloud-stub=1.0-1');

  expect(result).toStrictEqual({ exitCode: 0, stdout: expect.toBeString(), stderr: '' });

  const requests = await ctx.runInContainer('grep', ' /ubuntu/[^d]*pool/', '/run/stub/requests');

  expect(requests.stdout).toBe(
    '200 archive.ubuntu.com /ubuntu/pool/main/cloud-stub_1.0-1_all.deb\n',
  );
});

test('it fetches a file from the snapshot when the live archive fails to serve it', async () => {
  const ctx = await setupTest();

  for (const suite of [ctx.codename, `${ctx.codename}-backports`, `${ctx.codename}-security`]) {
    await createStubAptSuite(ctx.live, suite);
    await createStubAptSuite(ctx.frozen, suite);
  }

  await createStubAptSuite(ctx.live, `${ctx.codename}-updates`, 'cloud-stub=1.0-1');
  await createStubAptSuite(ctx.frozen, `${ctx.codename}-updates`, 'cloud-stub=1.0-1');

  await ctx.writeFaults('503 all /ubuntu/pool/main/cloud-stub_1.0-1_all.deb');
  await ctx.startArchive();

  const result = await ctx.runStep('cloud-stub=1.0-1');

  expect(result).toStrictEqual({ exitCode: 0, stdout: expect.toBeString(), stderr: '' });

  const installed = await ctx.runInContainer('dpkg-query', '-W', 'cloud-stub');
  const requests = await ctx.runInContainer('grep', ' /ubuntu/[^d]*pool/', '/run/stub/requests');

  expect(installed.stdout).toBe('cloud-stub\t1.0-1\n');

  expect(requests.stdout).toBe(
    '503 archive.ubuntu.com /ubuntu/pool/main/cloud-stub_1.0-1_all.deb\n200 snapshot.ubuntu.com /ubuntu/20260101T000000Z/pool/main/cloud-stub_1.0-1_all.deb\n',
  );
});

test('it fetches a list again after a wait when the snapshot fails to serve it at first', async () => {
  const ctx = await setupTest();

  for (const suite of [ctx.codename, `${ctx.codename}-backports`, `${ctx.codename}-security`]) {
    await createStubAptSuite(ctx.live, suite);
    await createStubAptSuite(ctx.frozen, suite);
  }

  const list = `/ubuntu/20260101T000000Z/dists/${ctx.codename}-updates/main/binary-amd64/Packages`;

  await createStubAptSuite(ctx.live, `${ctx.codename}-updates`);
  await createStubAptSuite(ctx.frozen, `${ctx.codename}-updates`, 'cloud-stub=1.0-1');

  await ctx.writeFaults(`503 2 ${list}`);
  await ctx.startArchive();

  const result = await ctx.runStep('cloud-stub=1.0-1');

  const failure = `E: Failed to fetch http://snapshot.ubuntu.com${list}  503  Service Unavailable [IP: 127.0.0.1 80]
E: Some index files failed to download. They have been ignored, or old ones used instead.
`;

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: expect.toBeString(),
    stderr: `${failure}install-ubuntu-packages: apt-get update exited 100, again in 10s
${failure}install-ubuntu-packages: apt-get update exited 100, again in 20s
`,
  });

  const installed = await ctx.runInContainer('dpkg-query', '-W', 'cloud-stub');

  const requests = await ctx.runInContainer(
    'grep',
    ` /ubuntu/20260101T000000Z/dists/${ctx.codename}-updates/main/`,
    '/run/stub/requests',
  );

  const pauses = await ctx.runInContainer('cat', '/run/clock/pauses');

  expect(installed.stdout).toBe('cloud-stub\t1.0-1\n');

  expect(requests.stdout).toBe(
    `503 snapshot.ubuntu.com ${list}\n503 snapshot.ubuntu.com ${list}\n200 snapshot.ubuntu.com ${list}\n`,
  );

  expect(pauses.stdout).toBe('10\n20\n');
});

test('it fetches a list again after five waits when the snapshot fails to serve it for minutes', async () => {
  const ctx = await setupTest();

  for (const suite of [ctx.codename, `${ctx.codename}-backports`, `${ctx.codename}-security`]) {
    await createStubAptSuite(ctx.live, suite);
    await createStubAptSuite(ctx.frozen, suite);
  }

  const list = `/ubuntu/20260101T000000Z/dists/${ctx.codename}-updates/main/binary-amd64/Packages`;

  await createStubAptSuite(ctx.live, `${ctx.codename}-updates`);
  await createStubAptSuite(ctx.frozen, `${ctx.codename}-updates`, 'cloud-stub=1.0-1');

  await ctx.writeFaults(`503 5 ${list}`);
  await ctx.startArchive();

  const result = await ctx.runStep('cloud-stub=1.0-1');

  const failure = `E: Failed to fetch http://snapshot.ubuntu.com${list}  503  Service Unavailable [IP: 127.0.0.1 80]
E: Some index files failed to download. They have been ignored, or old ones used instead.
`;

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: expect.toBeString(),
    stderr: `${failure}install-ubuntu-packages: apt-get update exited 100, again in 10s
${failure}install-ubuntu-packages: apt-get update exited 100, again in 20s
${failure}install-ubuntu-packages: apt-get update exited 100, again in 40s
${failure}install-ubuntu-packages: apt-get update exited 100, again in 80s
${failure}install-ubuntu-packages: apt-get update exited 100, again in 160s
`,
  });

  const installed = await ctx.runInContainer('dpkg-query', '-W', 'cloud-stub');
  const pauses = await ctx.runInContainer('cat', '/run/clock/pauses');

  expect(installed.stdout).toBe('cloud-stub\t1.0-1\n');
  expect(pauses.stdout).toBe('10\n20\n40\n80\n160\n');
});

test('it fetches a file again after six waits when the snapshot fails to serve it for minutes', async () => {
  const ctx = await setupTest();

  for (const suite of [ctx.codename, `${ctx.codename}-backports`, `${ctx.codename}-security`]) {
    await createStubAptSuite(ctx.live, suite);
    await createStubAptSuite(ctx.frozen, suite);
  }

  const deb = '/ubuntu/20260101T000000Z/pool/main/cloud-stub_1.0-1_all.deb';

  await createStubAptSuite(ctx.live, `${ctx.codename}-updates`, 'cloud-stub=1.0-2');
  await createStubAptSuite(ctx.frozen, `${ctx.codename}-updates`, 'cloud-stub=1.0-1');

  await ctx.writeFaults(`503 6 ${deb}`);
  await ctx.startArchive();

  const result = await ctx.runStep('cloud-stub=1.0-1');

  const failure = `E: Failed to fetch http://snapshot.ubuntu.com${deb}  503  Service Unavailable [IP: 127.0.0.1 80]
E: Some files failed to download
`;

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: expect.toBeString(),
    stderr: `${failure}install-ubuntu-packages: apt-get install exited 100, again in 10s
${failure}install-ubuntu-packages: apt-get install exited 100, again in 20s
${failure}install-ubuntu-packages: apt-get install exited 100, again in 40s
${failure}install-ubuntu-packages: apt-get install exited 100, again in 80s
${failure}install-ubuntu-packages: apt-get install exited 100, again in 160s
${failure}install-ubuntu-packages: apt-get install exited 100, again in 320s
`,
  });

  const installed = await ctx.runInContainer('dpkg-query', '-W', 'cloud-stub');
  const requests = await ctx.runInContainer('grep', ' /ubuntu/[^d]*pool/', '/run/stub/requests');
  const pauses = await ctx.runInContainer('cat', '/run/clock/pauses');

  expect(installed.stdout).toBe('cloud-stub\t1.0-1\n');

  expect(requests.stdout).toBe(
    `${`503 snapshot.ubuntu.com ${deb}\n`.repeat(6)}200 snapshot.ubuntu.com ${deb}\n`,
  );

  expect(pauses.stdout).toBe('10\n20\n40\n80\n160\n320\n');
});

test('it fails with apt s error when the snapshot keeps failing a list', async () => {
  const ctx = await setupTest();

  for (const suite of [ctx.codename, `${ctx.codename}-backports`, `${ctx.codename}-security`]) {
    await createStubAptSuite(ctx.live, suite);
    await createStubAptSuite(ctx.frozen, suite);
  }

  const list = `/ubuntu/20260101T000000Z/dists/${ctx.codename}-updates/main/binary-amd64/Packages`;

  await createStubAptSuite(ctx.live, `${ctx.codename}-updates`);
  await createStubAptSuite(ctx.frozen, `${ctx.codename}-updates`, 'cloud-stub=1.0-1');

  await ctx.writeFaults(`503 all ${list}`);
  await ctx.startArchive();

  const result = await ctx.runStep('cloud-stub=1.0-1');

  const failure = `E: Failed to fetch http://snapshot.ubuntu.com${list}  503  Service Unavailable [IP: 127.0.0.1 80]
E: Some index files failed to download. They have been ignored, or old ones used instead.
`;

  expect(result).toStrictEqual({
    exitCode: 100,
    stdout: expect.toBeString(),
    stderr: `${[10, 20, 40, 80, 160, 320]
      .map(
        (pause) =>
          `${failure}install-ubuntu-packages: apt-get update exited 100, again in ${pause}s\n`,
      )
      .join('')}${failure}`,
  });

  const requests = await ctx.runInContainer(
    'grep',
    '-c',
    ` /ubuntu/20260101T000000Z/dists/${ctx.codename}-updates/main/`,
    '/run/stub/requests',
  );

  const pauses = await ctx.runInContainer('cat', '/run/clock/pauses');

  expect(requests.stdout).toBe('7\n');
  expect(pauses.stdout).toBe('10\n20\n40\n80\n160\n320\n');
});

test('it leaves the image s own apt sources and no pin', async () => {
  const ctx = await setupTest();

  for (const suite of [
    `${ctx.codename}-updates`,
    `${ctx.codename}-backports`,
    `${ctx.codename}-security`,
  ]) {
    await createStubAptSuite(ctx.live, suite);
    await createStubAptSuite(ctx.frozen, suite);
  }

  await createStubAptSuite(ctx.live, ctx.codename);
  await createStubAptSuite(ctx.frozen, ctx.codename, 'cloud-stub=1.0-1');

  await ctx.startArchive();

  const result = await ctx.runStep('cloud-stub=1.0-1');

  expect(result).toStrictEqual({ exitCode: 0, stdout: expect.toBeString(), stderr: '' });

  const after = await ctx.runInContainer(
    'sh',
    '-c',
    'cd /etc/apt && find sources.list.d preferences.d | sort && ls -A /var/lib/apt/lists',
  );

  expect(after.stdout).toBe('preferences.d\nsources.list.d\nsources.list.d/ubuntu.sources\n');
});

test('it refuses a call without a package', async () => {
  const tree = createTempDir('install-ubuntu-packages-').path;

  const result = await run([
    'env',
    '-i',
    'PATH=/usr/bin:/bin',
    `HOME=${tree}`,
    `TMPDIR=${tree}`,
    'sh',
    join(import.meta.dir, '../../images/agent/sbin/install-ubuntu-packages'),
    'http://snapshot.ubuntu.com/ubuntu/20260101T000000Z/',
  ]);

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: install-ubuntu-packages <snapshot URI> <package>=<version>...\n',
  });
});
