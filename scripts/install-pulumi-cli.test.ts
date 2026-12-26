import { expect, mock, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { $ } from 'bun';
import { z } from 'zod';
import { installPulumiCLI, parseInstallArgs, pickPluginInstall } from './install-pulumi-cli.ts';
import { buildRealProgramHandler } from './src/test-utils/build-real-program-handler.ts';
import { buildStubReleaseCurl } from './src/test-utils/build-stub-release-curl.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

async function setupTest() {
  const temp = createTempDir('install-pulumi-cli-');
  const release = join(temp.path, 'release');
  const served = join(temp.path, 'pulumi');
  const runnerTemp = join(temp.path, 'runner-temp');
  const githubPath = join(temp.path, 'github-path');
  const infra = join(temp.path, 'package.json');
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  await mkdir(join(release, 'pulumi'), { recursive: true });
  await mkdir(served);
  await mkdir(runnerTemp);

  // the real checksum, archive and extracted CLI run on the case's files, in the C locale
  const runner = buildStubRunner(
    buildStubReleaseCurl(served),
    buildRealProgramHandler(['sha256sum', 'tar', join(runnerTemp, 'pulumi', 'pulumi')], {
      PATH: process.env['PATH'] ?? '',
      LC_ALL: 'C',
    }),
  );

  return {
    infra,
    release,
    served,
    cli: join(release, 'pulumi', 'pulumi'),
    tarball: join(served, 'pulumi-v1.2.3-linux-x64.tar.gz'),
    checksums: join(served, 'pulumi-1.2.3-checksums.txt'),
    runnerTemp,
    githubPath,
    runner,
    printOut,
    printErr,
    install: (paths: Readonly<{ runnerTemp: string; githubPath: string }>) =>
      installPulumiCLI({
        run: runner.run,
        args: [],
        infraManifestPath: infra,
        ...paths,
        printOut,
        printErr,
      }),
    installWithArgs: (
      paths: Readonly<{ runnerTemp: string; githubPath: string }>,
      args: readonly string[],
    ) =>
      installPulumiCLI({
        run: runner.run,
        args,
        infraManifestPath: infra,
        ...paths,
        printOut,
        printErr,
      }),

    // the command as the release job runs it: the entry point, its argv and its environment, with a
    // stand-in curl first on PATH that serves the case's release folder
    runCommand: async (args: readonly string[]) => {
      const stubs = join(temp.path, 'stubs');

      createStubBin(stubs, 'curl', {
        script: [
          '#!/bin/bash',
          'for url; do :; done',
          'name="$(basename "$url")"',
          '[ -f "$SERVED/$name" ] || { echo "curl: (22) The requested URL returned error: 404" >&2; exit 22; }',
          'if [ "$1" = -fsSLO ]; then cp "$SERVED/$name" .; else cat "$SERVED/$name"; fi',
          '',
        ].join('\n'),
      });

      const child = Bun.spawn(
        [process.execPath, join(import.meta.dir, 'install-pulumi-cli.ts'), ...args],
        {
          env: {
            PATH: `${stubs}:${process.env['PATH'] ?? ''}`,
            LC_ALL: 'C',
            SERVED: served,
            RUNNER_TEMP: runnerTemp,
            GITHUB_PATH: githubPath,
          },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );

      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);

      return { exitCode, stdout, stderr };
    },
  };
}

test.each([
  { args: ['--cli-only'], cliCalls: '' },
  { args: [], cliCalls: 'pulumi plugin install resource kubernetes <kubernetes pin>\n' },
])(
  'it installs the pinned CLI when its command runs with $args, and the plugin only without --cli-only',
  async (row) => {
    const ctx = await setupTest();
    const infraText = await Bun.file(join(import.meta.dir, '..', 'infra', 'package.json')).text();

    const pins = z
      .object({
        dependencies: z.object({ '@pulumi/pulumi': z.string(), '@pulumi/kubernetes': z.string() }),
      })
      .parse(JSON.parse(infraText)).dependencies;

    const tarballName = `pulumi-v${pins['@pulumi/pulumi']}-linux-x64.tar.gz`;
    const cliCallsPath = join(ctx.runnerTemp, 'cli-calls');

    await writeFile(ctx.cli, `#!/bin/sh\necho "pulumi $*" >> '${cliCallsPath}'\n`);
    await chmod(ctx.cli, 0o755);
    await writeFile(cliCallsPath, '');
    await $`tar -C ${ctx.release} -czf ${join(ctx.served, tarballName)} pulumi`;

    const archive = await Bun.file(join(ctx.served, tarballName)).bytes();

    const sum = new Bun.CryptoHasher('sha256').update(archive).digest('hex');

    await writeFile(
      join(ctx.served, `pulumi-${pins['@pulumi/pulumi']}-checksums.txt`),
      `${sum}  ${tarballName}\n`,
    );

    const result = await ctx.runCommand(row.args);

    expect({
      ...result,
      githubPathsText: await Bun.file(ctx.githubPath).text(),
      cliCalls: await Bun.file(cliCallsPath).text(),
    }).toStrictEqual({
      exitCode: 0,
      stdout: `${tarballName}: OK\n`,
      stderr: '',
      githubPathsText: `${ctx.runnerTemp}/pulumi\n`,
      cliCalls: row.cliCalls.replace('<kubernetes pin>', pins['@pulumi/kubernetes']),
    });
  },
);

test('it installs only the pinned release for --cli-only, even with a kubernetes pin', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.infra,
    '{"dependencies":{"@pulumi/pulumi":"1.2.3","@pulumi/kubernetes":"4.5.6"}}\n',
  );

  await writeFile(ctx.cli, '#!/bin/sh\necho "pulumi $*"\n');
  await chmod(ctx.cli, 0o755);
  await $`tar -C ${ctx.release} -czf ${ctx.tarball} pulumi`;

  const archive = await Bun.file(ctx.tarball).bytes();

  const sum = new Bun.CryptoHasher('sha256').update(archive).digest('hex');

  await writeFile(ctx.checksums, `${sum}  pulumi-v1.2.3-linux-x64.tar.gz\n`);

  const exitCode = await ctx.installWithArgs(ctx, ['--cli-only']);
  const githubPathsText = await Bun.file(ctx.githubPath).text();

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
    argvs: ctx.runner.calls.map((call) => call.argv),
    githubPathsText,
  }).toStrictEqual({
    exitCode: 0,
    stdout: 'pulumi-v1.2.3-linux-x64.tar.gz: OK\n',
    stderr: '',
    argvs: [
      [
        'curl',
        '-fsSLO',
        '--retry',
        '4',
        '--retry-connrefused',
        '--max-time',
        '90',
        'https://get.pulumi.com/releases/sdk/pulumi-v1.2.3-linux-x64.tar.gz',
      ],
      [
        'curl',
        '-fsSL',
        '--retry',
        '4',
        '--retry-connrefused',
        '--max-time',
        '90',
        'https://get.pulumi.com/releases/sdk/pulumi-1.2.3-checksums.txt',
      ],
      ['sha256sum', '-c', '-'],
      ['tar', '-xzf', 'pulumi-v1.2.3-linux-x64.tar.gz'],
    ],
    githubPathsText: `${ctx.runnerTemp}/pulumi\n`,
  });
});

test('it installs the pinned release and adds it to the path', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.infra,
    '{"dependencies":{"@pulumi/pulumi":"1.2.3","@pulumi/kubernetes":"4.5.6"}}\n',
  );

  await writeFile(ctx.cli, '#!/bin/sh\necho "pulumi $*"\n');
  await chmod(ctx.cli, 0o755);
  await $`tar -C ${ctx.release} -czf ${ctx.tarball} pulumi`;

  const archive = await Bun.file(ctx.tarball).bytes();

  const sum = new Bun.CryptoHasher('sha256').update(archive).digest('hex');

  await writeFile(
    ctx.checksums,
    `${sum}  pulumi-v1.2.3-linux-x64.tar.gz\n${sum}  pulumi-v1.2.3-darwin-arm64.tar.gz\n`,
  );

  await writeFile(ctx.githubPath, '/earlier/bin\n');

  const exitCode = await ctx.install(ctx);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout: 'pulumi-v1.2.3-linux-x64.tar.gz: OK\npulumi plugin install resource kubernetes 4.5.6\n',
    stderr: '',
  });

  expect(ctx.runner.calls.map((call) => call.argv)).toStrictEqual([
    [
      'curl',
      '-fsSLO',
      '--retry',
      '4',
      '--retry-connrefused',
      '--max-time',
      '90',
      'https://get.pulumi.com/releases/sdk/pulumi-v1.2.3-linux-x64.tar.gz',
    ],
    [
      'curl',
      '-fsSL',
      '--retry',
      '4',
      '--retry-connrefused',
      '--max-time',
      '90',
      'https://get.pulumi.com/releases/sdk/pulumi-1.2.3-checksums.txt',
    ],
    ['sha256sum', '-c', '-'],
    ['tar', '-xzf', 'pulumi-v1.2.3-linux-x64.tar.gz'],
    [
      join(ctx.runnerTemp, 'pulumi', 'pulumi'),
      'plugin',
      'install',
      'resource',
      'kubernetes',
      '4.5.6',
    ],
  ]);

  const installed = await Bun.file(join(ctx.runnerTemp, 'pulumi', 'pulumi')).bytes();
  const built = await Bun.file(ctx.cli).bytes();

  expect(installed).toStrictEqual(built);

  const githubPathsText = await Bun.file(ctx.githubPath).text();

  expect(githubPathsText).toBe(`/earlier/bin\n${ctx.runnerTemp}/pulumi\n`);
});

test('it installs no plugin when infra pins no kubernetes provider', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.infra, '{"dependencies":{"@pulumi/pulumi":"1.2.3"}}\n');
  await writeFile(ctx.cli, '#!/bin/sh\necho "pulumi $*"\n');
  await chmod(ctx.cli, 0o755);
  await $`tar -C ${ctx.release} -czf ${ctx.tarball} pulumi`;

  const archive = await Bun.file(ctx.tarball).bytes();

  const sum = new Bun.CryptoHasher('sha256').update(archive).digest('hex');

  await writeFile(ctx.checksums, `${sum}  pulumi-v1.2.3-linux-x64.tar.gz\n`);

  const exitCode = await ctx.install(ctx);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: 'pulumi-v1.2.3-linux-x64.tar.gz: OK\n',
    stderr: '',
  });

  expect(ctx.runner.calls.map((call) => call.argv)).toStrictEqual([
    [
      'curl',
      '-fsSLO',
      '--retry',
      '4',
      '--retry-connrefused',
      '--max-time',
      '90',
      'https://get.pulumi.com/releases/sdk/pulumi-v1.2.3-linux-x64.tar.gz',
    ],
    [
      'curl',
      '-fsSL',
      '--retry',
      '4',
      '--retry-connrefused',
      '--max-time',
      '90',
      'https://get.pulumi.com/releases/sdk/pulumi-1.2.3-checksums.txt',
    ],
    ['sha256sum', '-c', '-'],
    ['tar', '-xzf', 'pulumi-v1.2.3-linux-x64.tar.gz'],
  ]);
});

test('it refuses a tarball whose checksum does not match', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.infra, '{"dependencies":{"@pulumi/pulumi":"1.2.3"}}\n');
  await writeFile(ctx.cli, '#!/bin/sh\necho pulumi\n');
  await $`tar -C ${ctx.release} -czf ${ctx.tarball} pulumi`;

  await writeFile(
    ctx.checksums,
    '1111111111111111111111111111111111111111111111111111111111111111  pulumi-v1.2.3-linux-x64.tar.gz\n',
  );

  const exitCode = await ctx.install(ctx);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: 'pulumi-v1.2.3-linux-x64.tar.gz: FAILED\n',
    stderr: 'sha256sum: WARNING: 1 computed checksum did NOT match\n',
  });

  expect(ctx.runner.calls.map((call) => call.argv)).toStrictEqual([
    [
      'curl',
      '-fsSLO',
      '--retry',
      '4',
      '--retry-connrefused',
      '--max-time',
      '90',
      'https://get.pulumi.com/releases/sdk/pulumi-v1.2.3-linux-x64.tar.gz',
    ],
    [
      'curl',
      '-fsSL',
      '--retry',
      '4',
      '--retry-connrefused',
      '--max-time',
      '90',
      'https://get.pulumi.com/releases/sdk/pulumi-1.2.3-checksums.txt',
    ],
    ['sha256sum', '-c', '-'],
  ]);

  expect(existsSync(join(ctx.runnerTemp, 'pulumi'))).toBeFalse();
  expect(existsSync(ctx.githubPath)).toBeFalse();
});

test('it fails when the checksum file lacks the tarball', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.infra, '{"dependencies":{"@pulumi/pulumi":"1.2.3"}}\n');
  await writeFile(ctx.cli, '#!/bin/sh\necho pulumi\n');
  await $`tar -C ${ctx.release} -czf ${ctx.tarball} pulumi`;

  await writeFile(
    ctx.checksums,
    '1111111111111111111111111111111111111111111111111111111111111111  pulumi-v1.2.3-darwin-arm64.tar.gz\n',
  );

  const exitCode = await ctx.install(ctx);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: "sha256sum: 'standard input': no properly formatted checksum lines found\n",
  });

  expect(ctx.runner.calls.map((call) => call.argv)).toStrictEqual([
    [
      'curl',
      '-fsSLO',
      '--retry',
      '4',
      '--retry-connrefused',
      '--max-time',
      '90',
      'https://get.pulumi.com/releases/sdk/pulumi-v1.2.3-linux-x64.tar.gz',
    ],
    [
      'curl',
      '-fsSL',
      '--retry',
      '4',
      '--retry-connrefused',
      '--max-time',
      '90',
      'https://get.pulumi.com/releases/sdk/pulumi-1.2.3-checksums.txt',
    ],
    ['sha256sum', '-c', '-'],
  ]);

  expect(existsSync(join(ctx.runnerTemp, 'pulumi'))).toBeFalse();
  expect(existsSync(ctx.githubPath)).toBeFalse();
});

test('it fails when the checksum file does not download', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.infra, '{"dependencies":{"@pulumi/pulumi":"1.2.3"}}\n');
  await writeFile(ctx.tarball, 'archive');

  const exitCode = await ctx.install(ctx);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "curl: (22) The requested URL returned error: 404\nsha256sum: 'standard input': no properly formatted checksum lines found\n",
  });

  expect(existsSync(ctx.githubPath)).toBeFalse();
});

test('it fails with curls error when the release is missing', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.infra, '{"dependencies":{"@pulumi/pulumi":"9.9.9"}}\n');

  const exitCode = await ctx.install(ctx);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 22,
    stdout: '',
    stderr: 'curl: (22) The requested URL returned error: 404\n',
  });

  expect(ctx.runner.calls.map((call) => call.argv)).toStrictEqual([
    [
      'curl',
      '-fsSLO',
      '--retry',
      '4',
      '--retry-connrefused',
      '--max-time',
      '90',
      'https://get.pulumi.com/releases/sdk/pulumi-v9.9.9-linux-x64.tar.gz',
    ],
  ]);

  expect(existsSync(ctx.githubPath)).toBeFalse();
});

test('it rejects a runner temp directory that does not exist', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.infra, '{"dependencies":{"@pulumi/pulumi":"1.2.3"}}\n');

  const installing = ctx.install({
    runnerTemp: join(ctx.runnerTemp, 'missing'),
    githubPath: ctx.githubPath,
  });

  await expect(installing).rejects.toMatchObject({ code: 'ENOENT' });

  expect(ctx.runner.calls).toStrictEqual([]);
});

test('it requires the runner temp directory', async () => {
  const ctx = await setupTest();
  const exitCode = await ctx.install({ runnerTemp: '', githubPath: ctx.githubPath });

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'install-pulumi-cli: RUNNER_TEMP: set RUNNER_TEMP to the directory the CLI goes in\n',
  });

  expect(ctx.runner.calls).toStrictEqual([]);
});

test('it requires the github path file', async () => {
  const ctx = await setupTest();
  const exitCode = await ctx.install({ runnerTemp: ctx.runnerTemp, githubPath: '' });

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'install-pulumi-cli: GITHUB_PATH: set GITHUB_PATH to the file that takes the paths for later steps\n',
  });

  expect(ctx.runner.calls).toStrictEqual([]);
});

test('it refuses an argument it does not take, before any download', async () => {
  const ctx = await setupTest();
  const exitCode = await ctx.installWithArgs(ctx, ['--cli-onyl']);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
    calls: ctx.runner.calls,
  }).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: install-pulumi-cli.ts [--cli-only]\n',
    calls: [],
  });
});

test.each([
  { args: [], expected: { cliOnly: false } },
  { args: ['--cli-only'], expected: { cliOnly: true } },
  { args: ['--cli-onyl'], expected: undefined },
  { args: ['cli-only'], expected: undefined },
])('#parseInstallArgs answers $expected for $args', (row) => {
  expect(parseInstallArgs(row.args)).toStrictEqual(row.expected);
});

test.each([
  { dependencies: { '@pulumi/kubernetes': '4.5.6' }, cliOnly: true, expected: { kind: 'skip' } },
  {
    dependencies: { '@pulumi/kubernetes': '4.5.6' },
    cliOnly: false,
    expected: { kind: 'kubernetes', version: '4.5.6' },
  },
  { dependencies: {}, cliOnly: false, expected: { kind: 'missing-pin' } },
  { dependencies: {}, cliOnly: true, expected: { kind: 'skip' } },
])('#pickPluginInstall picks $expected.kind for cliOnly $cliOnly', (row) => {
  expect(pickPluginInstall(row.dependencies, row.cliOnly)).toStrictEqual(row.expected);
});
