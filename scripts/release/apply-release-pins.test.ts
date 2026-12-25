import { expect, mock, onTestFinished, test } from 'bun:test';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRealProgramHandler } from '../src/test-utils/build-real-program-handler.ts';
import { buildStubBunInstall } from '../src/test-utils/build-stub-bun-install.ts';
import { buildStubReleaseDocker } from '../src/test-utils/build-stub-release-docker.ts';
import { buildStubRunner } from '../src/test-utils/build-stub-runner.ts';
import { createRestoreJobFiles } from '../src/test-utils/create-restore-job-files.ts';
import { getReleaseRecord } from '../src/test-utils/get-release-record.ts';
import { applyReleasePins } from './apply-release-pins.ts';

async function setupTest() {
  const root = await mkdtemp(join(tmpdir(), 'apply-release-pins-'));

  onTestFinished(() => rm(root, { recursive: true, force: true }));

  await Promise.all(
    [
      'nixos/hosts/geoffcloud',
      'nixos/packages',
      'images/agent/noslop',
      'images/agent/boxxy',
      'images/atc-gateway',
      'images/pepys',
      'infra',
      'deploy/nixie',
      'deploy/pepys',
      'deploy/files',
      'deploy/boxxy',
      'scripts/release',
    ].map((directory) => mkdir(join(root, directory), { recursive: true })),
  );

  await writeFile(
    join(root, 'infra/package.json'),
    '{\n  "dependencies": {\n    "@impz/pulumi": "1.0.1"\n  }\n}\n',
  );

  await writeFile(
    join(root, 'nixos/packages/impz-pulumi-plugin.nix'),
    `  version = "1.0.1";\n  sha256 = "${'5'.repeat(64)}";\n`,
  );

  const nixImageFile = await readFile(join(import.meta.dir, '../nix-image.sh'), 'utf8');

  return {
    root,

    // the imp release's plugin asset, which the checkout already pins at 1.0.1
    pluginAssetSums: { 'pulumi-resource-impz-v1.0.1-linux-amd64.tar.gz': '5'.repeat(64) },
    restoreJobsWriter: join(import.meta.dir, '../../infra/cluster/write-restore-jobs.ts'),
    nixImage: /^NIX_IMAGE='(?<image>[^']+)'$/mu.exec(nixImageFile)?.groups?.['image'] ?? '',
    checkout: join(import.meta.dir, '../..'),
    owner: `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`,
    printOut: mock<(text: string) => void>(),
    readText: mock((path: string) => readFile(path, 'utf8')),
  };
}

test('it pins the input, the lock and both images', async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix':
      '    imp = {\n      url = "github:zgeoff/impz/4211437b";\n      inputs.nixpkgs.follows = "nixpkgs";\n    };\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"${'4'.repeat(40)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `  services.imp = {\n    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'1'.repeat(64)}";\n  };\n  services.preview = {\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:0.33.0@sha256:${'2'.repeat(64)}";\n  };\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:0.33.0@sha256:${'2'.repeat(64)}\nARG ATC_VERSION=4.2.0\n`,
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  await writeFile(join(ctx.root, 'scripts/release/release-pins.json'), '{}\n');

  const lock = `{"nodes":{"imp":{"locked":{"rev":"c5bea940${'c'.repeat(32)}"}}}}\n`;
  const stub = buildStubRunner(buildStubReleaseDocker({ lock }).answer);

  const applied = await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    Object.keys(files).map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(applied).toBeUndefined();

  expect(tree).toStrictEqual([
    '    imp = {\n      url = "github:zgeoff/impz/c5bea940";\n      inputs.nixpkgs.follows = "nixpkgs";\n    };\n',
    lock,
    `  services.imp = {\n    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'3'.repeat(64)}";\n  };\n  services.preview = {\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'4'.repeat(64)}";\n  };\n`,
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'4'.repeat(64)}\nARG ATC_VERSION=4.2.0\n`,
  ]);

  expect(ctx.printOut).toHaveBeenCalledExactlyOnceWith(
    'pinned imp-host 1.0.1\npinned imp-base 1.0.1\nimp-pulumi-plugin already pins 1.0.1\n',
  );
});

test('it locks the flake in the pinned Nix image and hands the lock back to the caller', async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix': '      url = "github:zgeoff/impz/4211437b";\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"${'4'.repeat(40)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'1'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}";\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}\n`,
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  await writeFile(join(ctx.root, 'scripts/release/release-pins.json'), '{}\n');

  const lock = `{"nodes":{"imp":{"locked":{"rev":"c5bea940${'c'.repeat(32)}"}}}}\n`;
  const stub = buildStubRunner(buildStubReleaseDocker({ lock }).answer);

  await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  expect(stub.calls.map((call) => call.argv)).toStrictEqual([
    [
      'docker',
      'run',
      '--rm',
      '-v',
      `${ctx.root}/nixos:/src`,
      '-w',
      '/src',
      ctx.nixImage,
      'sh',
      '-c',
      `nix --extra-experimental-features 'nix-command flakes' flake lock && chown ${ctx.owner} flake.lock`,
    ],
  ]);
});

test('it hands the github token to the lock by its environment, never in an argv', async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix': '      url = "github:zgeoff/impz/4211437b";\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"${'4'.repeat(40)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'1'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}";\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}\n`,
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  await writeFile(join(ctx.root, 'scripts/release/release-pins.json'), '{}\n');

  const docker = buildStubReleaseDocker({
    lock: `{"nodes":{"imp":{"locked":{"rev":"c5bea940${'c'.repeat(32)}"}}}}\n`,
  });

  const stub = buildStubRunner(docker.answer);

  await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: { NIX_GITHUB_TOKEN: 'ghs_exampletoken' },
    printOut: ctx.printOut,
  });

  expect(docker.nixConfigs).toStrictEqual(['access-tokens = github.com=ghs_exampletoken']);

  expect(stub.calls.map((call) => call.argv.slice(5, 10))).toStrictEqual([
    ['-w', '/src', '-e', 'NIX_CONFIG', ctx.nixImage],
  ]);

  expect(JSON.stringify(stub.calls.map((call) => call.argv))).not.toInclude('ghs_exampletoken');
});

test('it adds the github token after the caller nix config', async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix': '      url = "github:zgeoff/impz/4211437b";\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"${'4'.repeat(40)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'1'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}";\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}\n`,
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  await writeFile(join(ctx.root, 'scripts/release/release-pins.json'), '{}\n');

  const docker = buildStubReleaseDocker({
    lock: `{"nodes":{"imp":{"locked":{"rev":"c5bea940${'c'.repeat(32)}"}}}}\n`,
  });

  const stub = buildStubRunner(docker.answer);

  await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: { NIX_CONFIG: 'connect-timeout = 5', NIX_GITHUB_TOKEN: 'ghs_exampletoken' },
    printOut: ctx.printOut,
  });

  expect(docker.nixConfigs).toStrictEqual([
    'connect-timeout = 5\naccess-tokens = github.com=ghs_exampletoken',
  ]);
});

test('it hands the lock no nix config without a github token', async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix': '      url = "github:zgeoff/impz/4211437b";\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"${'4'.repeat(40)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'1'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}";\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}\n`,
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  await writeFile(join(ctx.root, 'scripts/release/release-pins.json'), '{}\n');

  const docker = buildStubReleaseDocker({
    lock: `{"nodes":{"imp":{"locked":{"rev":"c5bea940${'c'.repeat(32)}"}}}}\n`,
  });

  const stub = buildStubRunner(docker.answer);

  await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: { NIX_CONFIG: 'access-tokens = example.invalid=other' },
    printOut: ctx.printOut,
  });

  expect(docker.nixConfigs).toStrictEqual([undefined]);
});

test('it keeps a newer imp-base and pins the host', async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix': '      url = "github:zgeoff/impz/4211437b";\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"${'4'.repeat(40)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'1'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.2@sha256:${'5'.repeat(64)}";\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.2@sha256:${'5'.repeat(64)}\n`,
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  await writeFile(join(ctx.root, 'scripts/release/release-pins.json'), '{}\n');

  const lock = `{"nodes":{"imp":{"locked":{"rev":"c5bea940${'c'.repeat(32)}"}}}}\n`;
  const stub = buildStubRunner(buildStubReleaseDocker({ lock }).answer);

  await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    Object.keys(files).map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(tree).toStrictEqual([
    '      url = "github:zgeoff/impz/c5bea940";\n',
    lock,
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'3'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.2@sha256:${'5'.repeat(64)}";\n`,
    `FROM ghcr.io/zgeoff/imp-base:1.0.2@sha256:${'5'.repeat(64)}\n`,
  ]);

  expect(ctx.printOut).toHaveBeenCalledExactlyOnceWith(
    'pinned imp-host 1.0.1\nimp-base pins 1.0.2, which is newer than 1.0.1\nimp-pulumi-plugin already pins 1.0.1\n',
  );
});

test('it runs no lock when imp-host already holds the release', async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix': '      url = "github:zgeoff/impz/c5bea940";\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"c5bea940${'c'.repeat(32)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'3'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:0.33.0@sha256:${'2'.repeat(64)}";\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:0.33.0@sha256:${'2'.repeat(64)}\n`,
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  await writeFile(join(ctx.root, 'scripts/release/release-pins.json'), '{}\n');

  const stub = buildStubRunner(buildStubReleaseDocker({}).answer);

  await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    Object.keys(files).map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(tree).toStrictEqual([
    '      url = "github:zgeoff/impz/c5bea940";\n',
    `{"nodes":{"imp":{"locked":{"rev":"c5bea940${'c'.repeat(32)}"}}}}\n`,
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'3'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'4'.repeat(64)}";\n`,
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'4'.repeat(64)}\n`,
  ]);

  expect(stub.calls).toStrictEqual([]);

  expect(ctx.printOut).toHaveBeenCalledExactlyOnceWith(
    'imp-host already pins 1.0.1\npinned imp-base 1.0.1\nimp-pulumi-plugin already pins 1.0.1\n',
  );
});

test('it refuses a lock that names another commit', async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix': '      url = "github:zgeoff/impz/4211437b";\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"${'4'.repeat(40)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'1'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}";\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}\n`,
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  await writeFile(join(ctx.root, 'scripts/release/release-pins.json'), '{}\n');

  const lock = `{"nodes":{"imp":{"locked":{"rev":"${'9'.repeat(40)}"}}}}\n`;
  const stub = buildStubRunner(buildStubReleaseDocker({ lock }).answer);

  const applied = await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  expect(applied).toStrictEqual(
    new Error(`nixos/flake.lock locks imp at ${'9'.repeat(40)}, want c5bea940${'c'.repeat(32)}`),
  );

  expect(ctx.printOut).not.toHaveBeenCalled();
});

test('it fails with the lock error when the lock fails', async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix': '      url = "github:zgeoff/impz/4211437b";\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"${'4'.repeat(40)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'1'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}";\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}\n`,
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  await writeFile(join(ctx.root, 'scripts/release/release-pins.json'), '{}\n');

  const lockError =
    "error: unable to download 'https://api.github.com/repos/zgeoff/impz/commits/c5bea940'";

  const stub = buildStubRunner(buildStubReleaseDocker({ lockError }).answer);

  const applied = await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const lock = await readFile(join(ctx.root, 'nixos/flake.lock'), 'utf8');

  expect(applied).toStrictEqual(new Error(lockError));
  expect(lock).toBe(`{"nodes":{"imp":{"locked":{"rev":"${'4'.repeat(40)}"}}}}\n`);
  expect(ctx.printOut).not.toHaveBeenCalled();
});

test("it writes the record's pin table entries with its pins", async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix': '      url = "github:zgeoff/impz/4211437b";\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"${'4'.repeat(40)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'1'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}";\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}\n`,
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  await writeFile(
    join(ctx.root, 'scripts/release/release-pins.json'),
    `{\n  "imp-base": {\n    "version": "1.0.0",\n    "digest": "sha256:${'2'.repeat(64)}"\n  },\n  "nixie": {\n    "version": "0.7.0",\n    "digest": "sha256:${'5'.repeat(64)}"\n  }\n}\n`,
  );

  const lock = `{"nodes":{"imp":{"locked":{"rev":"c5bea940${'c'.repeat(32)}"}}}}\n`;
  const stub = buildStubRunner(buildStubReleaseDocker({ lock }).answer);

  await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const table = await readFile(join(ctx.root, 'scripts/release/release-pins.json'), 'utf8');

  expect(table).toBe(
    `{\n  "imp-host": {\n    "version": "1.0.1",\n    "digest": "sha256:${'3'.repeat(64)}",\n    "commit": "c5bea940"\n  },\n  "imp-base": {\n    "version": "1.0.1",\n    "digest": "sha256:${'4'.repeat(64)}"\n  },\n  "imp-pulumi-plugin": {\n    "version": "1.0.1",\n    "sum": "${'5'.repeat(64)}"\n  },\n  "nixie": {\n    "version": "0.7.0",\n    "digest": "sha256:${'5'.repeat(64)}"\n  }\n}\n`,
  );
});

test('it puts the pin table back when the lock fails', async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix': '      url = "github:zgeoff/impz/4211437b";\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"${'4'.repeat(40)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'1'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}";\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}\n`,
    'scripts/release/release-pins.json': `{\n  "imp-base": {\n    "version": "1.0.0",\n    "digest": "sha256:${'2'.repeat(64)}"\n  }\n}\n`,
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  const lockError =
    "error: unable to download 'https://api.github.com/repos/zgeoff/impz/commits/c5bea940'";

  const stub = buildStubRunner(buildStubReleaseDocker({ lockError }).answer);

  const applied = await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    Object.keys(files).map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(applied).toStrictEqual(new Error(lockError));
  expect(tree).toStrictEqual(Object.values(files));
});

test('it refuses the release pinned with another digest without writing', async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix': '      url = "github:zgeoff/impz/c5bea940";\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"c5bea940${'c'.repeat(32)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'1'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}";\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}\n`,
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  await writeFile(join(ctx.root, 'scripts/release/release-pins.json'), '{}\n');

  const stub = buildStubRunner(buildStubReleaseDocker({}).answer);

  const applied = await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    Object.keys(files).map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(applied).toStrictEqual(
    new Error(
      `imp-host pins 1.0.1 with sha256:${'1'.repeat(64)}, but the release lists sha256:${'3'.repeat(64)}`,
    ),
  );

  expect(tree).toStrictEqual(Object.values(files));
  expect(stub.calls).toStrictEqual([]);
});

test('it refuses imp-base pins that disagree without writing', async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix': '      url = "github:zgeoff/impz/4211437b";\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"${'4'.repeat(40)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'1'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:0.33.0@sha256:${'2'.repeat(64)}";\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'2'.repeat(64)}\n`,
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  await writeFile(join(ctx.root, 'scripts/release/release-pins.json'), '{}\n');

  const stub = buildStubRunner(buildStubReleaseDocker({}).answer);

  const applied = await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    Object.keys(files).map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(applied).toStrictEqual(
    new Error('imp-base pins 1.0.0 in one line and 0.33.0 in another: pin both at one release'),
  );

  expect(tree).toStrictEqual(Object.values(files));
  expect(stub.calls).toStrictEqual([]);
});

test('it pins an atc release in the real pin files and keeps every other line', async () => {
  const ctx = await setupTest();

  const paths = [
    'images/agent/Dockerfile',
    'nixos/packages/atc.nix',
    'images/atc-gateway/versions.env',
  ];

  await Promise.all(paths.map((path) => copyFile(join(ctx.checkout, path), join(ctx.root, path))));

  await copyFile(
    join(ctx.checkout, 'scripts/release/release-pins.json'),
    join(ctx.root, 'scripts/release/release-pins.json'),
  );

  const before = await Promise.all(paths.map((path) => readFile(join(ctx.root, path), 'utf8')));

  const stub = buildStubRunner();

  await applyReleasePins({
    record: getReleaseRecord('atc'),
    version: '99.0.0',
    values: {
      sha256sums: `${'a'.repeat(64)}  atc-linux-x64\n${'b'.repeat(64)}  atc-gateway-linux-x64\n`,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(paths.map((path) => readFile(join(ctx.root, path), 'utf8')));

  expect(tree).toStrictEqual([
    (before[0] ?? '')
      .replace(/^ARG ATC_VERSION=.*$/mu, 'ARG ATC_VERSION=99.0.0')
      .replace(/^ARG ATC_SHA256=.*$/mu, `ARG ATC_SHA256=${'a'.repeat(64)}`),
    (before[1] ?? '')
      .replace(/^ {2}version = ".*";$/mu, '  version = "99.0.0";')
      .replace(/^ {2}sha256 = ".*";$/mu, `  sha256 = "${'a'.repeat(64)}";`),
    (before[2] ?? '')
      .replace(/^ATC_RELEASE=.*$/mu, 'ATC_RELEASE=@zgeoff/atc@99.0.0')
      .replace(/^ATC_ASSET_SHA256=.*$/mu, `ATC_ASSET_SHA256=${'b'.repeat(64)}`)
      .replace(/^GATEWAY_IMAGE_TAG=.*$/mu, 'GATEWAY_IMAGE_TAG=99.0.0'),
  ]);

  expect(stub.calls).toStrictEqual([]);

  expect(ctx.printOut).toHaveBeenCalledExactlyOnceWith(
    'pinned atc-agent 99.0.0\npinned atc-daemon 99.0.0\npinned atc-gateway 99.0.0\n',
  );
});

test('it pins every nixie image and the contract and kit packages at the release, then writes the restore Job and locks the package', async () => {
  const ctx = await setupTest();

  const stack = `config:
  geoff-cloud:atcGateway:
    image: ghcr.io/zgeoff/atc-gateway:5.0.0@sha256:${'1'.repeat(64)}
    backupImage: ghcr.io/zgeoff/atc-gateway-backup:5.0.0-r1@sha256:${'2'.repeat(64)}
    publicURL: https://gateway.example.org
    daemons:
      harbour:
        address: 100.64.0.9:8415
        daemonID: 7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d
    defaultDaemon: harbour
  geoff-cloud:nixie:
    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'a'.repeat(64)}
    webImage: ghcr.io/zgeoff/nixie-web:0.7.0@sha256:${'b'.repeat(64)}
    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'c'.repeat(64)}
`;

  const pinned = stack
    .replace(`nixie:0.7.0@sha256:${'a'.repeat(64)}`, `nixie:0.7.2@sha256:${'d'.repeat(64)}`)
    .replace(`nixie-web:0.7.0@sha256:${'b'.repeat(64)}`, `nixie-web:0.7.2@sha256:${'e'.repeat(64)}`)
    .replace(
      `nixie-backup:0.7.0@sha256:${'c'.repeat(64)}`,
      `nixie-backup:0.7.2@sha256:${'f'.repeat(64)}`,
    );

  const files = {
    'infra/Pulumi.prod.yaml': stack,
    ...(await createRestoreJobFiles(stack)),
    'package.json':
      '{\n  "devDependencies": {\n    "@heynixie/contract": "0.7.0",\n    "zod": "4.6.7"\n  }\n}\n',
    'infra/package.json':
      '{\n  "dependencies": {\n    "@heynixie/pulumi-k8s": "0.7.0",\n    "zod": "4.6.7"\n  }\n}\n',
    'bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@heynixie/contract": ["@heynixie/contract@0.7.0", "", {}, "sha512-old"],\n    "@heynixie/pulumi-k8s": ["@heynixie/pulumi-k8s@0.7.0", "", {}, "sha512-old-kit"],\n  },\n}\n',
    'scripts/release/release-pins.json': '{}\n',
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  const expected = await createRestoreJobFiles(pinned);

  const stub = buildStubRunner(
    buildStubBunInstall({
      lock: '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@heynixie/contract": ["@heynixie/contract@0.7.2", "", {}, "sha512-new"],\n    "@heynixie/pulumi-k8s": ["@heynixie/pulumi-k8s@0.7.2", "", {}, "sha512-new-kit"],\n  },\n}\n',
    }),
    buildRealProgramHandler(['bun']),
  );

  const applied = await applyReleasePins({
    record: getReleaseRecord('nixie'),
    version: '0.7.2',
    values: {
      digests: {
        nixie: `sha256:${'d'.repeat(64)}`,
        'nixie-web': `sha256:${'e'.repeat(64)}`,
        'nixie-backup': `sha256:${'f'.repeat(64)}`,
      },
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: { GH_TOKEN: 'ghs_exampletoken' },
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    [
      'infra/Pulumi.prod.yaml',
      'deploy/nixie/restore-job.yaml',
      'package.json',
      'infra/package.json',
      'bun.lock',
    ].map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(applied).toBeUndefined();

  expect(tree).toStrictEqual([
    pinned,
    expected['deploy/nixie/restore-job.yaml'],
    '{\n  "devDependencies": {\n    "@heynixie/contract": "0.7.2",\n    "zod": "4.6.7"\n  }\n}\n',
    '{\n  "dependencies": {\n    "@heynixie/pulumi-k8s": "0.7.2",\n    "zod": "4.6.7"\n  }\n}\n',
    '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@heynixie/contract": ["@heynixie/contract@0.7.2", "", {}, "sha512-new"],\n    "@heynixie/pulumi-k8s": ["@heynixie/pulumi-k8s@0.7.2", "", {}, "sha512-new-kit"],\n  },\n}\n',
  ]);

  expect(stub.calls).toStrictEqual([
    {
      argv: ['bun', ctx.restoreJobsWriter, ctx.root],
      stdin: '',
      options: {},
    },
    {
      argv: ['bun', 'install', '--lockfile-only'],
      stdin: '',
      options: { cwd: ctx.root, env: { GH_TOKEN: 'ghs_exampletoken' } },
    },
  ]);

  expect(ctx.printOut).toHaveBeenCalledExactlyOnceWith(
    'pinned nixie 0.7.2\npinned nixie-web 0.7.2\npinned nixie-backup 0.7.2\npinned nixie-contract 0.7.2\n',
  );
});

test('it checks the bun lock through the given reader', async () => {
  const ctx = await setupTest();

  const stack = `config:
  geoff-cloud:atcGateway:
    image: ghcr.io/zgeoff/atc-gateway:5.0.0@sha256:${'1'.repeat(64)}
    backupImage: ghcr.io/zgeoff/atc-gateway-backup:5.0.0-r1@sha256:${'2'.repeat(64)}
    publicURL: https://gateway.example.org
    daemons:
      harbour:
        address: 100.64.0.9:8415
        daemonID: 7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d
    defaultDaemon: harbour
  geoff-cloud:nixie:
    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'a'.repeat(64)}
    webImage: ghcr.io/zgeoff/nixie-web:0.7.0@sha256:${'b'.repeat(64)}
    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'c'.repeat(64)}
`;

  const files = {
    'infra/Pulumi.prod.yaml': stack,
    ...(await createRestoreJobFiles(stack)),
    'package.json': '{\n  "devDependencies": {\n    "@heynixie/contract": "0.7.0"\n  }\n}\n',
    'infra/package.json': '{\n  "dependencies": {\n    "@heynixie/pulumi-k8s": "0.7.0"\n  }\n}\n',
    'bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@heynixie/contract": ["@heynixie/contract@0.7.0", "", {}, "sha512-old"],\n    "@heynixie/pulumi-k8s": ["@heynixie/pulumi-k8s@0.7.0", "", {}, "sha512-old-kit"],\n  },\n}\n',
    'scripts/release/release-pins.json': '{}\n',
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  const stub = buildStubRunner(
    buildStubBunInstall({
      lock: '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@heynixie/contract": ["@heynixie/contract@0.7.2", "", {}, "sha512-new"],\n    "@heynixie/pulumi-k8s": ["@heynixie/pulumi-k8s@0.7.2", "", {}, "sha512-new-kit"],\n  },\n}\n',
    }),
    buildRealProgramHandler(['bun']),
  );

  const applied = await applyReleasePins({
    record: getReleaseRecord('nixie'),
    version: '0.7.2',
    values: {
      digests: {
        nixie: `sha256:${'d'.repeat(64)}`,
        'nixie-web': `sha256:${'e'.repeat(64)}`,
        'nixie-backup': `sha256:${'f'.repeat(64)}`,
      },
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  expect(applied).toBeUndefined();
  expect(ctx.readText).toHaveBeenLastCalledWith(join(ctx.root, 'bun.lock'));
});

test('it puts the pins, the lock and the pin table back when the package fails to install', async () => {
  const ctx = await setupTest();

  const stack = `config:
  geoff-cloud:atcGateway:
    image: ghcr.io/zgeoff/atc-gateway:5.0.0@sha256:${'1'.repeat(64)}
    backupImage: ghcr.io/zgeoff/atc-gateway-backup:5.0.0-r1@sha256:${'2'.repeat(64)}
    publicURL: https://gateway.example.org
    daemons:
      harbour:
        address: 100.64.0.9:8415
        daemonID: 7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d
    defaultDaemon: harbour
  geoff-cloud:nixie:
    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'a'.repeat(64)}
    webImage: ghcr.io/zgeoff/nixie-web:0.7.0@sha256:${'b'.repeat(64)}
    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'c'.repeat(64)}
`;

  const files = {
    'infra/Pulumi.prod.yaml': stack,
    ...(await createRestoreJobFiles(stack)),
    'package.json': '{\n  "devDependencies": {\n    "@heynixie/contract": "0.7.0"\n  }\n}\n',
    'infra/package.json': '{\n  "dependencies": {\n    "@heynixie/pulumi-k8s": "0.7.0"\n  }\n}\n',
    'bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@heynixie/contract": ["@heynixie/contract@0.7.0", "", {}, "sha512-old"],\n    "@heynixie/pulumi-k8s": ["@heynixie/pulumi-k8s@0.7.0", "", {}, "sha512-old-kit"],\n  },\n}\n',
    'scripts/release/release-pins.json': '{}\n',
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  const stub = buildStubRunner(
    buildStubBunInstall({ error: 'error: @heynixie/contract@0.7.2 failed to resolve' }),
    buildRealProgramHandler(['bun']),
  );

  const applied = await applyReleasePins({
    record: getReleaseRecord('nixie'),
    version: '0.7.2',
    values: {
      digests: {
        nixie: `sha256:${'d'.repeat(64)}`,
        'nixie-web': `sha256:${'e'.repeat(64)}`,
        'nixie-backup': `sha256:${'f'.repeat(64)}`,
      },
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    Object.keys(files).map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(applied).toStrictEqual(new Error('error: @heynixie/contract@0.7.2 failed to resolve'));
  expect(tree).toStrictEqual(Object.values(files));
  expect(ctx.printOut).not.toHaveBeenCalled();
});

test('it puts the pins, the restore Job and the pin table back when the restore Job fails to write', async () => {
  const ctx = await setupTest();

  const stack = `config:
  geoff-cloud:atcGateway:
    image: ghcr.io/zgeoff/atc-gateway:5.0.0@sha256:${'1'.repeat(64)}
    backupImage: ghcr.io/zgeoff/atc-gateway-backup:5.0.0-r1@sha256:${'2'.repeat(64)}
    publicURL: https://gateway.example.org
    daemons:
      harbour:
        address: 100.64.0.9:8415
        daemonID: 7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d
    defaultDaemon: harbour
  geoff-cloud:nixie:
    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'a'.repeat(64)}
    webImage: ghcr.io/zgeoff/nixie-web:0.7.0@sha256:${'b'.repeat(64)}
    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'c'.repeat(64)}
`;

  // the writer refuses a stack config with no atcGateway block, as one a person broke by hand
  const files = {
    'infra/Pulumi.prod.yaml': stack.replace(/ {2}geoff-cloud:atcGateway:\n(?: {4}.*\n)+/u, ''),
    ...(await createRestoreJobFiles(stack)),
    'package.json': '{\n  "devDependencies": {\n    "@heynixie/contract": "0.7.0"\n  }\n}\n',
    'infra/package.json': '{\n  "dependencies": {\n    "@heynixie/pulumi-k8s": "0.7.0"\n  }\n}\n',
    'bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@heynixie/contract": ["@heynixie/contract@0.7.0", "", {}, "sha512-old"],\n    "@heynixie/pulumi-k8s": ["@heynixie/pulumi-k8s@0.7.0", "", {}, "sha512-old-kit"],\n  },\n}\n',
    'scripts/release/release-pins.json': '{}\n',
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  const stub = buildStubRunner(buildRealProgramHandler(['bun']));

  const applied = await applyReleasePins({
    record: getReleaseRecord('nixie'),
    version: '0.7.2',
    values: {
      digests: {
        nixie: `sha256:${'d'.repeat(64)}`,
        'nixie-web': `sha256:${'e'.repeat(64)}`,
        'nixie-backup': `sha256:${'f'.repeat(64)}`,
      },
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    Object.keys(files).map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(applied).toStrictEqual(
    new Error(
      'write-restore-jobs: infra/Pulumi.prod.yaml sets no geoff-cloud:atcGateway or no geoff-cloud:nixie',
    ),
  );

  expect(tree).toStrictEqual(Object.values(files));
  expect(ctx.printOut).not.toHaveBeenCalled();
});

test('it refuses a lock that resolves the contract package at another version', async () => {
  const ctx = await setupTest();

  const stack = `config:
  geoff-cloud:atcGateway:
    image: ghcr.io/zgeoff/atc-gateway:5.0.0@sha256:${'1'.repeat(64)}
    backupImage: ghcr.io/zgeoff/atc-gateway-backup:5.0.0-r1@sha256:${'2'.repeat(64)}
    publicURL: https://gateway.example.org
    daemons:
      harbour:
        address: 100.64.0.9:8415
        daemonID: 7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d
    defaultDaemon: harbour
  geoff-cloud:nixie:
    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'a'.repeat(64)}
    webImage: ghcr.io/zgeoff/nixie-web:0.7.0@sha256:${'b'.repeat(64)}
    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'c'.repeat(64)}
`;

  const files = {
    'infra/Pulumi.prod.yaml': stack,
    ...(await createRestoreJobFiles(stack)),
    'package.json': '{\n  "devDependencies": {\n    "@heynixie/contract": "0.7.0"\n  }\n}\n',
    'infra/package.json': '{\n  "dependencies": {\n    "@heynixie/pulumi-k8s": "0.7.0"\n  }\n}\n',
    'bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@heynixie/contract": ["@heynixie/contract@0.7.0", "", {}, "sha512-old"],\n    "@heynixie/pulumi-k8s": ["@heynixie/pulumi-k8s@0.7.0", "", {}, "sha512-old-kit"],\n  },\n}\n',
    'scripts/release/release-pins.json': '{}\n',
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  const stub = buildStubRunner(
    buildStubBunInstall({
      lock: '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@heynixie/contract": ["@heynixie/contract@0.7.1", "", {}, "sha512-other"],\n    "@heynixie/pulumi-k8s": ["@heynixie/pulumi-k8s@0.7.2", "", {}, "sha512-new-kit"],\n  },\n}\n',
    }),
    buildRealProgramHandler(['bun']),
  );

  const applied = await applyReleasePins({
    record: getReleaseRecord('nixie'),
    version: '0.7.2',
    values: {
      digests: {
        nixie: `sha256:${'d'.repeat(64)}`,
        'nixie-web': `sha256:${'e'.repeat(64)}`,
        'nixie-backup': `sha256:${'f'.repeat(64)}`,
      },
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    Object.keys(files).map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(applied).toStrictEqual(
    new Error('bun.lock locks @heynixie/contract at 0.7.1, want 0.7.2'),
  );

  expect(tree).toStrictEqual(Object.values(files));
});

test('it refuses a lock that holds no entry for the kit package at the release', async () => {
  const ctx = await setupTest();

  const stack = `config:
  geoff-cloud:atcGateway:
    image: ghcr.io/zgeoff/atc-gateway:5.0.0@sha256:${'1'.repeat(64)}
    backupImage: ghcr.io/zgeoff/atc-gateway-backup:5.0.0-r1@sha256:${'2'.repeat(64)}
    publicURL: https://gateway.example.org
    daemons:
      harbour:
        address: 100.64.0.9:8415
        daemonID: 7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d
    defaultDaemon: harbour
  geoff-cloud:nixie:
    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'a'.repeat(64)}
    webImage: ghcr.io/zgeoff/nixie-web:0.7.0@sha256:${'b'.repeat(64)}
    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'c'.repeat(64)}
`;

  const files = {
    'infra/Pulumi.prod.yaml': stack,
    ...(await createRestoreJobFiles(stack)),
    'package.json': '{\n  "devDependencies": {\n    "@heynixie/contract": "0.7.0"\n  }\n}\n',
    'infra/package.json': '{\n  "dependencies": {\n    "@heynixie/pulumi-k8s": "0.7.0"\n  }\n}\n',
    'bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@heynixie/contract": ["@heynixie/contract@0.7.0", "", {}, "sha512-old"],\n    "@heynixie/pulumi-k8s": ["@heynixie/pulumi-k8s@0.7.0", "", {}, "sha512-old-kit"],\n  },\n}\n',
    'scripts/release/release-pins.json': '{}\n',
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  const stub = buildStubRunner(
    buildStubBunInstall({
      lock: '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@heynixie/contract": ["@heynixie/contract@0.7.2", "", {}, "sha512-new"],\n  },\n}\n',
    }),
    buildRealProgramHandler(['bun']),
  );

  const applied = await applyReleasePins({
    record: getReleaseRecord('nixie'),
    version: '0.7.2',
    values: {
      digests: {
        nixie: `sha256:${'d'.repeat(64)}`,
        'nixie-web': `sha256:${'e'.repeat(64)}`,
        'nixie-backup': `sha256:${'f'.repeat(64)}`,
      },
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    Object.keys(files).map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(applied).toStrictEqual(
    new Error('bun.lock locks @heynixie/pulumi-k8s at no version, want 0.7.2'),
  );

  expect(tree).toStrictEqual(Object.values(files));
});

test('it pins noslop in the image and its package, and locks the package in the folder of its lock', async () => {
  const ctx = await setupTest();

  const files = {
    'images/agent/Dockerfile': 'ARG BUN_VERSION=1.4.4\nARG NOSLOP_VERSION=0.4.0\n',
    'images/agent/noslop/package.json':
      '{\n  "private": true,\n  "dependencies": {\n    "@noslop/cli": "0.4.0"\n  }\n}\n',
    'images/agent/noslop/bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@noslop/cli": ["@noslop/cli@0.4.0", "", {}, "sha512-old"],\n  },\n}\n',
    'scripts/release/release-pins.json': '{}\n',
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  const lock =
    '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@noslop/cli": ["@noslop/cli@0.5.0", "", {}, "sha512-new"],\n  },\n}\n';

  const stub = buildStubRunner(buildStubBunInstall({ lock }));

  const applied = await applyReleasePins({
    record: getReleaseRecord('noslop'),
    version: '0.5.0',
    values: {},
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    [
      'images/agent/Dockerfile',
      'images/agent/noslop/package.json',
      'images/agent/noslop/bun.lock',
    ].map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(applied).toBeUndefined();

  expect(tree).toStrictEqual([
    'ARG BUN_VERSION=1.4.4\nARG NOSLOP_VERSION=0.5.0\n',
    '{\n  "private": true,\n  "dependencies": {\n    "@noslop/cli": "0.5.0"\n  }\n}\n',
    lock,
  ]);

  expect(stub.calls).toStrictEqual([
    {
      argv: ['bun', 'install', '--lockfile-only'],
      stdin: '',
      options: { cwd: join(ctx.root, 'images/agent/noslop'), env: {} },
    },
  ]);
});

test('it pins the pepys host and every @pepys package at the release, and locks the packages in the folder of their lock', async () => {
  const ctx = await setupTest();

  const files = {
    'images/pepys/versions.env': `PEPYS_RELEASE=v0.6.3\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=${'1'.repeat(64)}\n`,
    'deploy/pepys/package.json':
      '{\n  "dependencies": {\n    "@pepys/api": "0.6.3",\n    "@pepys/cli": "0.6.3",\n    "@pepys/ingest": "0.6.3",\n    "@pepys/kit": "0.6.3",\n    "@pepys/source-github": "0.6.3",\n    "@pepys/source-telemetry": "0.6.3",\n    "zod": "4.6.7"\n  },\n  "overrides": {\n    "@pepys/kit": "$@pepys/kit"\n  }\n}\n',
    'deploy/pepys/bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@pepys/api": ["@pepys/api@0.6.3", "", {}, "sha512-old"],\n  },\n}\n',
    'scripts/release/release-pins.json': '{}\n',
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  const lock =
    '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@pepys/api": ["@pepys/api@0.6.4", "", {}, "sha512-a"],\n    "@pepys/cli": ["@pepys/cli@0.6.4", "", {}, "sha512-b"],\n    "@pepys/ingest": ["@pepys/ingest@0.6.4", "", {}, "sha512-c"],\n    "@pepys/kit": ["@pepys/kit@0.6.4", "", {}, "sha512-d"],\n    "@pepys/source-github": ["@pepys/source-github@0.6.4", "", {}, "sha512-e"],\n    "@pepys/source-telemetry": ["@pepys/source-telemetry@0.6.4", "", {}, "sha512-f"],\n  },\n}\n';

  const stub = buildStubRunner(buildStubBunInstall({ lock }));

  const applied = await applyReleasePins({
    record: getReleaseRecord('pepys'),
    version: '0.6.4',
    values: { assetSums: { 'pepys-host-linux-x64': '2'.repeat(64) } },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    [
      'images/pepys/versions.env',
      'deploy/pepys/package.json',
      'deploy/pepys/bun.lock',
      'scripts/release/release-pins.json',
    ].map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(applied).toBeUndefined();

  expect(tree).toStrictEqual([
    `PEPYS_RELEASE=v0.6.4\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=${'2'.repeat(64)}\n`,
    '{\n  "dependencies": {\n    "@pepys/api": "0.6.4",\n    "@pepys/cli": "0.6.4",\n    "@pepys/ingest": "0.6.4",\n    "@pepys/kit": "0.6.4",\n    "@pepys/source-github": "0.6.4",\n    "@pepys/source-telemetry": "0.6.4",\n    "zod": "4.6.7"\n  },\n  "overrides": {\n    "@pepys/kit": "$@pepys/kit"\n  }\n}\n',
    lock,
    `{\n  "pepys-host": {\n    "version": "0.6.4",\n    "sum": "${'2'.repeat(64)}"\n  },\n  "pepys-packages": {\n    "version": "0.6.4"\n  }\n}\n`,
  ]);

  expect(stub.calls).toStrictEqual([
    {
      argv: ['bun', 'install', '--lockfile-only'],
      stdin: '',
      options: { cwd: join(ctx.root, 'deploy/pepys'), env: {} },
    },
  ]);
});

test('it puts every file back when the install leaves a lock that does not parse', async () => {
  const ctx = await setupTest();

  const files = {
    'images/agent/Dockerfile': 'ARG BUN_VERSION=1.4.4\nARG NOSLOP_VERSION=0.4.0\n',
    'images/agent/noslop/package.json':
      '{\n  "private": true,\n  "dependencies": {\n    "@noslop/cli": "0.4.0"\n  }\n}\n',
    'images/agent/noslop/bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@noslop/cli": ["@noslop/cli@0.4.0", "", {}, "sha512-old"],\n  },\n}\n',
    'scripts/release/release-pins.json': '{}\n',
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  const stub = buildStubRunner(buildStubBunInstall({ lock: '{' }));

  const applied = await applyReleasePins({
    record: getReleaseRecord('noslop'),
    version: '0.5.0',
    values: {},
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    Object.keys(files).map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(applied).toBeInstanceOf(Error);
  expect(tree).toStrictEqual(Object.values(files));
});

test('it pins the boxxy CLI in the image and its package, and locks the package in the folder of its lock', async () => {
  const ctx = await setupTest();

  const files = {
    'images/agent/Dockerfile': 'ARG BUN_VERSION=1.4.4\nARG BOXXY_CLI_VERSION=0.13.0\n',
    'images/agent/boxxy/package.json':
      '{\n  "private": true,\n  "dependencies": {\n    "@boxxy/cli": "0.13.0"\n  }\n}\n',
    'images/agent/boxxy/bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@boxxy/cli": ["@boxxy/cli@0.13.0", "", {}, "sha512-old"],\n  },\n}\n',
    'scripts/release/release-pins.json': '{}\n',
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  const lock =
    '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@boxxy/cli": ["@boxxy/cli@0.14.0", "", {}, "sha512-new"],\n  },\n}\n';

  const stub = buildStubRunner(buildStubBunInstall({ lock }));

  const applied = await applyReleasePins({
    record: getReleaseRecord('boxxy-cli'),
    version: '0.14.0',
    values: {},
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    [
      'images/agent/Dockerfile',
      'images/agent/boxxy/package.json',
      'images/agent/boxxy/bun.lock',
    ].map((path) => readFile(join(ctx.root, path), 'utf8')),
  );

  expect(applied).toBeUndefined();

  expect(tree).toStrictEqual([
    'ARG BUN_VERSION=1.4.4\nARG BOXXY_CLI_VERSION=0.14.0\n',
    '{\n  "private": true,\n  "dependencies": {\n    "@boxxy/cli": "0.14.0"\n  }\n}\n',
    lock,
  ]);

  expect(stub.calls).toStrictEqual([
    {
      argv: ['bun', 'install', '--lockfile-only'],
      stdin: '',
      options: { cwd: join(ctx.root, 'images/agent/boxxy'), env: {} },
    },
  ]);
});

test('it refuses a checkout that lacks a pin file', async () => {
  const ctx = await setupTest();

  const stub = buildStubRunner();

  const applied = await applyReleasePins({
    record: getReleaseRecord('auto-mode'),
    version: '2.1.0',
    values: { tarballSum: 'd'.repeat(64) },
    root: join(ctx.root, 'missing'),
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  expect(applied).toStrictEqual(
    new Error(
      'images/agent/Dockerfile is missing: run this from the root of a zgeoff/cloud checkout',
    ),
  );
});

test('it moves the imp plugin pin with the Pulumi package and locks the package', async () => {
  const ctx = await setupTest();

  const files = {
    'nixos/flake.nix': '      url = "github:zgeoff/impz/c5bea940";\n',
    'nixos/flake.lock': `{"nodes":{"imp":{"locked":{"rev":"c5bea940${'c'.repeat(32)}"}}}}\n`,
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'3'.repeat(64)}";\n    impRegistryImage = "ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'4'.repeat(64)}";\n`,
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'4'.repeat(64)}\n`,
    'infra/package.json':
      '{\n  "dependencies": {\n    "@impz/pulumi": "1.0.0",\n    "zod": "4.6.7"\n  }\n}\n',
    'nixos/packages/impz-pulumi-plugin.nix': `  version = "1.0.0";\n  # the digest GitHub shows\n  sha256 = "${'a'.repeat(64)}";\n`,
    'bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@impz/pulumi": ["@impz/pulumi@1.0.0", "", {}, "sha512-old"],\n  },\n}\n',
    'scripts/release/release-pins.json': '{}\n',
  };

  await Promise.all(
    Object.entries(files).map((entry: readonly [string, string]) =>
      writeFile(join(ctx.root, entry[0]), entry[1]),
    ),
  );

  const stub = buildStubRunner(
    buildStubBunInstall({
      lock: '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@impz/pulumi": ["@impz/pulumi@1.0.1", "", {}, "sha512-new"],\n  },\n}\n',
    }),
  );

  const applied = await applyReleasePins({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    values: {
      commit: `c5bea940${'c'.repeat(32)}`,
      digests: { 'imp-host': `sha256:${'3'.repeat(64)}`, 'imp-base': `sha256:${'4'.repeat(64)}` },
      assetSums: ctx.pluginAssetSums,
    },
    root: ctx.root,
    run: stub.run,
    readText: ctx.readText,
    env: {},
    printOut: ctx.printOut,
  });

  const tree = await Promise.all(
    ['infra/package.json', 'nixos/packages/impz-pulumi-plugin.nix', 'bun.lock'].map((path) =>
      readFile(join(ctx.root, path), 'utf8'),
    ),
  );

  expect(applied).toBeUndefined();

  expect(tree).toStrictEqual([
    '{\n  "dependencies": {\n    "@impz/pulumi": "1.0.1",\n    "zod": "4.6.7"\n  }\n}\n',
    `  version = "1.0.1";\n  # the digest GitHub shows\n  sha256 = "${'5'.repeat(64)}";\n`,
    '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@impz/pulumi": ["@impz/pulumi@1.0.1", "", {}, "sha512-new"],\n  },\n}\n',
  ]);

  expect(stub.calls.map((call) => call.argv)).toStrictEqual([
    ['bun', 'install', '--lockfile-only'],
  ]);
});
