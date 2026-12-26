import { expect, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildStubReleaseGH } from '../src/test-utils/build-stub-release-gh.ts';
import { buildStubRunner } from '../src/test-utils/build-stub-runner.ts';
import { readReleaseBumps } from './read-release-bumps.ts';

async function setupTest() {
  const root = await mkdtemp(join(tmpdir(), 'read-release-bumps-'));

  onTestFinished(() => rm(root, { recursive: true, force: true }));

  await Promise.all(
    [
      'images/agent/noslop',
      'nixos/packages',
      'nixos/hosts/geoffcloud',
      'images/atc-gateway',
      'images/agent/stickybeak',
      'images/pepys',
      'deploy/pepys',
      'infra',
    ].map((directory) => mkdir(join(root, directory), { recursive: true })),
  );

  // pepys and noslop at their newest releases in every case, so each case reads the pins it names
  await writeFile(join(root, 'images/pepys/versions.env'), 'PEPYS_RELEASE=v0.4.0\n');

  await writeFile(
    join(root, 'deploy/pepys/package.json'),
    '{\n  "dependencies": {\n    "@pepys/api": "0.4.0"\n  }\n}\n',
  );

  await writeFile(
    join(root, 'images/agent/noslop/package.json'),
    '{\n  "dependencies": {\n    "@noslop/cli": "0.4.0"\n  }\n}\n',
  );

  await writeFile(
    join(root, 'images/agent/stickybeak/package.json'),
    '{\n  "dependencies": {\n    "@stickybeak/cli": "0.1.0"\n  }\n}\n',
  );

  // the imp plugin pin at the imp release most cases name; a case that moves imp rewrites it
  await writeFile(
    join(root, 'infra/package.json'),
    '{\n  "dependencies": {\n    "@impz/pulumi": "1.0.1"\n  }\n}\n',
  );

  await writeFile(
    join(root, 'nixos/packages/impz-pulumi-plugin.nix'),
    `  version = "1.0.1";\n  sha256 = "${'a'.repeat(64)}";\n`,
  );

  return { root };
}

test('it finds nothing when every pin holds its newest release', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images/agent/Dockerfile'),
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'2'.repeat(64)}\nARG ATC_VERSION=4.3.0\nARG BOXXY_CLI_VERSION=0.2.0\nARG STICKYBEAK_CLI_VERSION=0.1.0\nARG NOSLOP_VERSION=0.4.0\nARG AUTO_MODE_VERSION=0.19.3\nARG CODEX_VERSION=0.172.0\n`,
  );

  await writeFile(join(ctx.root, 'nixos/packages/atc.nix'), '  version = "4.3.0";\n');

  await writeFile(
    join(ctx.root, 'images/atc-gateway/versions.env'),
    'ATC_RELEASE=@zgeoff/atc@4.3.0\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/hosts/geoffcloud/configuration.nix'),
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'1'.repeat(64)}";\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/Pulumi.prod.yaml'),
    `    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'3'.repeat(64)}\n    codeImage: ghcr.io/zgeoff/nixie-code:0.7.0@sha256:${'4'.repeat(64)}\n    computerImage: ghcr.io/zgeoff/nixie-computer:0.7.0@sha256:${'4'.repeat(64)}\n    drawImage: ghcr.io/zgeoff/nixie-render:0.7.0@sha256:${'4'.repeat(64)}\n    modelGuestImage: oven/bun:1-slim@sha256:${'4'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'6'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'7'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'8'.repeat(64)}\n`,
  );

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [{ tag: '@zgeoff/atc@4.3.0' }],
        'zgeoff/impz': [{ tag: 'v1.0.1' }],
        'zgeoff/nixie': [{ tag: 'v0.7.0' }],
        'zgeoff/pepys': [{ tag: 'v0.4.0' }],
        'zgeoff/stickybeak': [{ tag: 'v0.1.0' }],
        'zgeoff/boxxy': [{ tag: '@boxxy/cli@0.2.0' }],
        'zgeoff/auto-mode': [{ tag: 'auto-mode-v0.19.3' }],
        'zgeoff/noslop': [{ tag: '@noslop/cli@0.4.0' }],
        'openai/codex': [{ tag: 'rust-v0.172.0' }],
      },
    }),
  );

  const bumps = await readReleaseBumps(ctx.root, stub.run);

  expect(bumps).toStrictEqual([]);

  expect(stub.calls.map((call) => call.argv.slice(0, 5))).toStrictEqual([
    ['gh', 'release', 'list', '-R', 'zgeoff/atc'],
    ['gh', 'release', 'list', '-R', 'zgeoff/impz'],
    ['gh', 'release', 'list', '-R', 'zgeoff/nixie'],
    ['gh', 'release', 'list', '-R', 'zgeoff/pepys'],
    ['gh', 'release', 'list', '-R', 'zgeoff/stickybeak'],
    ['gh', 'release', 'list', '-R', 'zgeoff/boxxy'],
    ['gh', 'release', 'list', '-R', 'zgeoff/auto-mode'],
    ['gh', 'release', 'list', '-R', 'zgeoff/noslop'],
    ['gh', 'release', 'list', '-R', 'openai/codex'],
  ]);
});

test('it finds the atc line with every pinned version when one pin is older', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images/agent/Dockerfile'),
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'2'.repeat(64)}\nARG ATC_VERSION=4.3.0\nARG BOXXY_CLI_VERSION=0.2.0\nARG STICKYBEAK_CLI_VERSION=0.1.0\nARG NOSLOP_VERSION=0.4.0\nARG AUTO_MODE_VERSION=0.19.3\nARG CODEX_VERSION=0.172.0\n`,
  );

  await writeFile(join(ctx.root, 'nixos/packages/atc.nix'), '  version = "2.26.2";\n');

  await writeFile(
    join(ctx.root, 'images/atc-gateway/versions.env'),
    'ATC_RELEASE=@zgeoff/atc@4.3.0\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/hosts/geoffcloud/configuration.nix'),
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'1'.repeat(64)}";\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/Pulumi.prod.yaml'),
    `    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'3'.repeat(64)}\n    codeImage: ghcr.io/zgeoff/nixie-code:0.7.0@sha256:${'4'.repeat(64)}\n    computerImage: ghcr.io/zgeoff/nixie-computer:0.7.0@sha256:${'4'.repeat(64)}\n    drawImage: ghcr.io/zgeoff/nixie-render:0.7.0@sha256:${'4'.repeat(64)}\n    modelGuestImage: oven/bun:1-slim@sha256:${'4'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'6'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'7'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'8'.repeat(64)}\n`,
  );

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [{ tag: '@zgeoff/atc@4.3.0' }],
        'zgeoff/impz': [{ tag: 'v1.0.1' }],
        'zgeoff/nixie': [{ tag: 'v0.7.0' }],
        'zgeoff/pepys': [{ tag: 'v0.4.0' }],
        'zgeoff/stickybeak': [{ tag: 'v0.1.0' }],
        'zgeoff/boxxy': [{ tag: '@boxxy/cli@0.2.0' }],
        'zgeoff/auto-mode': [{ tag: 'auto-mode-v0.19.3' }],
        'zgeoff/noslop': [{ tag: '@noslop/cli@0.4.0' }],
        'openai/codex': [{ tag: 'rust-v0.172.0' }],
      },
    }),
  );

  const bumps = await readReleaseBumps(ctx.root, stub.run);

  expect(bumps).toStrictEqual(['atc 4.3.0 4.3.0 2.26.2 4.3.0']);
});

test('it finds imp and nixie updates together', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images/agent/Dockerfile'),
    `FROM ghcr.io/zgeoff/imp-base:0.33.0@sha256:${'2'.repeat(64)}\nARG ATC_VERSION=4.3.0\nARG BOXXY_CLI_VERSION=0.2.0\nARG STICKYBEAK_CLI_VERSION=0.1.0\nARG NOSLOP_VERSION=0.4.0\nARG AUTO_MODE_VERSION=0.19.3\nARG CODEX_VERSION=0.172.0\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/package.json'),
    '{\n  "dependencies": {\n    "@impz/pulumi": "1.0.0"\n  }\n}\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/packages/impz-pulumi-plugin.nix'),
    `  version = "1.0.0";\n  sha256 = "${'a'.repeat(64)}";\n`,
  );

  await writeFile(join(ctx.root, 'nixos/packages/atc.nix'), '  version = "4.3.0";\n');

  await writeFile(
    join(ctx.root, 'images/atc-gateway/versions.env'),
    'ATC_RELEASE=@zgeoff/atc@4.3.0\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/hosts/geoffcloud/configuration.nix'),
    `    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'1'.repeat(64)}";\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/Pulumi.prod.yaml'),
    `    image: ghcr.io/zgeoff/nixie:0.6.2@sha256:${'3'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'7'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'8'.repeat(64)}\n`,
  );

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [{ tag: '@zgeoff/atc@4.3.0' }],
        'zgeoff/impz': [{ tag: 'v1.0.1' }],
        'zgeoff/nixie': [{ tag: 'v0.7.0' }],
        'zgeoff/pepys': [{ tag: 'v0.4.0' }],
        'zgeoff/stickybeak': [{ tag: 'v0.1.0' }],
        'zgeoff/boxxy': [{ tag: '@boxxy/cli@0.2.0' }],
        'zgeoff/auto-mode': [{ tag: 'auto-mode-v0.19.3' }],
        'zgeoff/noslop': [{ tag: '@noslop/cli@0.4.0' }],
        'openai/codex': [{ tag: 'rust-v0.172.0' }],
      },
    }),
  );

  const bumps = await readReleaseBumps(ctx.root, stub.run);

  expect(bumps).toStrictEqual(['imp 1.0.1 1.0.0 0.33.0 1.0.0', 'nixie 0.7.0 0.6.2']);
});

test('it finds the auto-mode line when the agent image pin is older', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images/agent/Dockerfile'),
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'2'.repeat(64)}\nARG ATC_VERSION=4.3.0\nARG BOXXY_CLI_VERSION=0.2.0\nARG STICKYBEAK_CLI_VERSION=0.1.0\nARG NOSLOP_VERSION=0.4.0\nARG AUTO_MODE_VERSION=0.17.0\nARG CODEX_VERSION=0.172.0\n`,
  );

  await writeFile(join(ctx.root, 'nixos/packages/atc.nix'), '  version = "4.3.0";\n');

  await writeFile(
    join(ctx.root, 'images/atc-gateway/versions.env'),
    'ATC_RELEASE=@zgeoff/atc@4.3.0\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/hosts/geoffcloud/configuration.nix'),
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'1'.repeat(64)}";\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/Pulumi.prod.yaml'),
    `    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'3'.repeat(64)}\n    codeImage: ghcr.io/zgeoff/nixie-code:0.7.0@sha256:${'4'.repeat(64)}\n    computerImage: ghcr.io/zgeoff/nixie-computer:0.7.0@sha256:${'4'.repeat(64)}\n    drawImage: ghcr.io/zgeoff/nixie-render:0.7.0@sha256:${'4'.repeat(64)}\n    modelGuestImage: oven/bun:1-slim@sha256:${'4'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'6'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'7'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'8'.repeat(64)}\n`,
  );

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [{ tag: '@zgeoff/atc@4.3.0' }],
        'zgeoff/impz': [{ tag: 'v1.0.1' }],
        'zgeoff/nixie': [{ tag: 'v0.7.0' }],
        'zgeoff/pepys': [{ tag: 'v0.4.0' }],
        'zgeoff/stickybeak': [{ tag: 'v0.1.0' }],
        'zgeoff/boxxy': [{ tag: '@boxxy/cli@0.2.0' }],
        'zgeoff/auto-mode': [{ tag: 'auto-mode-v0.19.3' }],
        'zgeoff/noslop': [{ tag: '@noslop/cli@0.4.0' }],
        'openai/codex': [{ tag: 'rust-v0.172.0' }],
      },
    }),
  );

  const bumps = await readReleaseBumps(ctx.root, stub.run);

  expect(bumps).toStrictEqual(['auto-mode 0.19.3 0.17.0']);
});

test('it finds the noslop line when its image and package pins are older', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images/agent/Dockerfile'),
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'2'.repeat(64)}\nARG ATC_VERSION=4.3.0\nARG BOXXY_CLI_VERSION=0.2.0\nARG STICKYBEAK_CLI_VERSION=0.1.0\nARG NOSLOP_VERSION=0.3.0\nARG AUTO_MODE_VERSION=0.19.3\nARG CODEX_VERSION=0.172.0\n`,
  );

  await writeFile(join(ctx.root, 'nixos/packages/atc.nix'), '  version = "4.3.0";\n');

  await writeFile(
    join(ctx.root, 'images/atc-gateway/versions.env'),
    'ATC_RELEASE=@zgeoff/atc@4.3.0\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/hosts/geoffcloud/configuration.nix'),
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'1'.repeat(64)}";\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/Pulumi.prod.yaml'),
    `    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'3'.repeat(64)}\n    codeImage: ghcr.io/zgeoff/nixie-code:0.7.0@sha256:${'4'.repeat(64)}\n    computerImage: ghcr.io/zgeoff/nixie-computer:0.7.0@sha256:${'4'.repeat(64)}\n    drawImage: ghcr.io/zgeoff/nixie-render:0.7.0@sha256:${'4'.repeat(64)}\n    modelGuestImage: oven/bun:1-slim@sha256:${'4'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'6'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'7'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'8'.repeat(64)}\n`,
  );

  await writeFile(
    join(ctx.root, 'images/agent/noslop/package.json'),
    '{\n  "dependencies": {\n    "@noslop/cli": "0.3.0"\n  }\n}\n',
  );

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [{ tag: '@zgeoff/atc@4.3.0' }],
        'zgeoff/impz': [{ tag: 'v1.0.1' }],
        'zgeoff/nixie': [{ tag: 'v0.7.0' }],
        'zgeoff/pepys': [{ tag: 'v0.4.0' }],
        'zgeoff/stickybeak': [{ tag: 'v0.1.0' }],
        'zgeoff/boxxy': [{ tag: '@boxxy/cli@0.2.0' }],
        'zgeoff/auto-mode': [{ tag: 'auto-mode-v0.19.3' }],
        'zgeoff/noslop': [{ tag: '@noslop/cli@0.4.0' }],
        'openai/codex': [{ tag: 'rust-v0.172.0' }],
      },
    }),
  );

  const bumps = await readReleaseBumps(ctx.root, stub.run);

  expect(bumps).toStrictEqual(['noslop 0.4.0 0.3.0']);
});

test('it finds the boxxy CLI line behind more than 30 newer releases of other boxxy packages', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images/agent/Dockerfile'),
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'2'.repeat(64)}\nARG ATC_VERSION=4.3.0\nARG BOXXY_CLI_VERSION=0.2.0\nARG STICKYBEAK_CLI_VERSION=0.1.0\nARG NOSLOP_VERSION=0.4.0\nARG AUTO_MODE_VERSION=0.19.3\nARG CODEX_VERSION=0.172.0\n`,
  );

  await writeFile(join(ctx.root, 'nixos/packages/atc.nix'), '  version = "4.3.0";\n');

  await writeFile(
    join(ctx.root, 'images/atc-gateway/versions.env'),
    'ATC_RELEASE=@zgeoff/atc@4.3.0\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/hosts/geoffcloud/configuration.nix'),
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'1'.repeat(64)}";\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/Pulumi.prod.yaml'),
    `    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'3'.repeat(64)}\n    codeImage: ghcr.io/zgeoff/nixie-code:0.7.0@sha256:${'4'.repeat(64)}\n    computerImage: ghcr.io/zgeoff/nixie-computer:0.7.0@sha256:${'4'.repeat(64)}\n    drawImage: ghcr.io/zgeoff/nixie-render:0.7.0@sha256:${'4'.repeat(64)}\n    modelGuestImage: oven/bun:1-slim@sha256:${'4'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'6'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'7'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'8'.repeat(64)}\n`,
  );

  // 40 releases of the server, newer than the CLI's newest
  const servers = Array.from({ length: 40 }, (_, index) => ({
    tag: `@boxxy/server@0.3.${39 - index}`,
  }));

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [{ tag: '@zgeoff/atc@4.3.0' }],
        'zgeoff/impz': [{ tag: 'v1.0.1' }],
        'zgeoff/nixie': [{ tag: 'v0.7.0' }],
        'zgeoff/pepys': [{ tag: 'v0.4.0' }],
        'zgeoff/stickybeak': [{ tag: 'v0.1.0' }],
        'zgeoff/boxxy': [...servers, { tag: '@boxxy/cli@0.3.0' }, { tag: '@boxxy/cli@0.2.0' }],
        'zgeoff/auto-mode': [{ tag: 'auto-mode-v0.19.3' }],
        'zgeoff/noslop': [{ tag: '@noslop/cli@0.4.0' }],
        'openai/codex': [{ tag: 'rust-v0.172.0' }],
      },
    }),
  );

  const bumps = await readReleaseBumps(ctx.root, stub.run);

  expect(bumps).toStrictEqual(['boxxy-cli 0.3.0 0.2.0']);

  expect(
    stub.calls
      .filter((call) => call.argv.includes('--limit'))
      .map((call) => [call.argv[4], call.argv[call.argv.indexOf('--limit') + 1]]),
  ).toStrictEqual([
    ['zgeoff/atc', '30'],
    ['zgeoff/impz', '30'],
    ['zgeoff/nixie', '30'],
    ['zgeoff/pepys', '30'],
    ['zgeoff/stickybeak', '30'],
    ['zgeoff/boxxy', '300'],
    ['zgeoff/auto-mode', '30'],
    ['zgeoff/noslop', '30'],
    ['openai/codex', '30'],
  ]);
});

test('it takes the highest version among the tags of the dependency own form', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images/agent/Dockerfile'),
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'2'.repeat(64)}\nARG ATC_VERSION=4.2.0\nARG BOXXY_CLI_VERSION=0.2.0\nARG STICKYBEAK_CLI_VERSION=0.1.0\nARG NOSLOP_VERSION=0.4.0\nARG AUTO_MODE_VERSION=0.19.3\nARG CODEX_VERSION=0.172.0\n`,
  );

  await writeFile(join(ctx.root, 'nixos/packages/atc.nix'), '  version = "4.2.0";\n');

  await writeFile(
    join(ctx.root, 'images/atc-gateway/versions.env'),
    'ATC_RELEASE=@zgeoff/atc@4.2.0\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/hosts/geoffcloud/configuration.nix'),
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'1'.repeat(64)}";\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/Pulumi.prod.yaml'),
    `    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'3'.repeat(64)}\n    codeImage: ghcr.io/zgeoff/nixie-code:0.7.0@sha256:${'4'.repeat(64)}\n    computerImage: ghcr.io/zgeoff/nixie-computer:0.7.0@sha256:${'4'.repeat(64)}\n    drawImage: ghcr.io/zgeoff/nixie-render:0.7.0@sha256:${'4'.repeat(64)}\n    modelGuestImage: oven/bun:1-slim@sha256:${'4'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'6'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'7'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'8'.repeat(64)}\n`,
  );

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [
          { tag: '@zgeoff/atc-client@9.0.0' },
          { tag: '@zgeoff/atc@4.9.0' },
          { tag: '@zgeoff/atc@4.10.0' },
          { tag: '@zgeoff/atc@4.3.0' },
        ],
        'zgeoff/impz': [{ tag: 'v1.0.1' }],
        'zgeoff/nixie': [{ tag: 'v0.7.0' }],
        'zgeoff/pepys': [{ tag: 'v0.4.0' }],
        'zgeoff/stickybeak': [{ tag: 'v0.1.0' }],
        'zgeoff/boxxy': [{ tag: '@boxxy/cli@0.2.0' }],
        'zgeoff/auto-mode': [{ tag: 'auto-mode-v0.19.3' }],
        'zgeoff/noslop': [{ tag: '@noslop/cli@0.4.0' }],
        'openai/codex': [{ tag: 'rust-v0.172.0' }],
      },
    }),
  );

  const bumps = await readReleaseBumps(ctx.root, stub.run);

  expect(bumps).toStrictEqual(['atc 4.10.0 4.2.0 4.2.0 4.2.0']);
});

test('it takes a prerelease of imp and of no other dependency', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images/agent/Dockerfile'),
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'2'.repeat(64)}\nARG ATC_VERSION=4.2.0\nARG BOXXY_CLI_VERSION=0.2.0\nARG STICKYBEAK_CLI_VERSION=0.1.0\nARG NOSLOP_VERSION=0.4.0\nARG AUTO_MODE_VERSION=0.19.3\nARG CODEX_VERSION=0.172.0\n`,
  );

  await writeFile(join(ctx.root, 'nixos/packages/atc.nix'), '  version = "4.2.0";\n');

  await writeFile(
    join(ctx.root, 'images/atc-gateway/versions.env'),
    'ATC_RELEASE=@zgeoff/atc@4.2.0\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/hosts/geoffcloud/configuration.nix'),
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'1'.repeat(64)}";\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/Pulumi.prod.yaml'),
    `    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'3'.repeat(64)}\n    codeImage: ghcr.io/zgeoff/nixie-code:0.7.0@sha256:${'4'.repeat(64)}\n    computerImage: ghcr.io/zgeoff/nixie-computer:0.7.0@sha256:${'4'.repeat(64)}\n    drawImage: ghcr.io/zgeoff/nixie-render:0.7.0@sha256:${'4'.repeat(64)}\n    modelGuestImage: oven/bun:1-slim@sha256:${'4'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'6'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'7'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'8'.repeat(64)}\n`,
  );

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [{ tag: '@zgeoff/atc@4.3.0-rc.1' }, { tag: '@zgeoff/atc@4.2.0' }],
        'zgeoff/impz': [{ tag: 'v1.2.3-rc.1' }, { tag: 'v1.0.1' }],
        'zgeoff/nixie': [{ tag: 'v0.7.0' }],
        'zgeoff/pepys': [{ tag: 'v0.4.0' }],
        'zgeoff/stickybeak': [{ tag: 'v0.1.0' }],
        'zgeoff/boxxy': [{ tag: '@boxxy/cli@0.2.0' }],
        'zgeoff/auto-mode': [{ tag: 'auto-mode-v0.19.3' }],
        'zgeoff/noslop': [{ tag: '@noslop/cli@0.4.0' }],
        'openai/codex': [{ tag: 'rust-v0.172.0' }],
      },
    }),
  );

  const bumps = await readReleaseBumps(ctx.root, stub.run);

  expect(bumps).toStrictEqual(['imp 1.2.3-rc.1 1.0.1 1.0.1 1.0.1']);
});

test('it finds nothing for a pin newer than the newest release', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images/agent/Dockerfile'),
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'2'.repeat(64)}\nARG ATC_VERSION=4.4.0\nARG BOXXY_CLI_VERSION=0.2.0\nARG STICKYBEAK_CLI_VERSION=0.1.0\nARG NOSLOP_VERSION=0.4.0\nARG AUTO_MODE_VERSION=0.19.3\nARG CODEX_VERSION=0.172.0\n`,
  );

  await writeFile(join(ctx.root, 'nixos/packages/atc.nix'), '  version = "4.3.0";\n');

  await writeFile(
    join(ctx.root, 'images/atc-gateway/versions.env'),
    'ATC_RELEASE=@zgeoff/atc@4.3.0\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/hosts/geoffcloud/configuration.nix'),
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'1'.repeat(64)}";\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/Pulumi.prod.yaml'),
    `    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'3'.repeat(64)}\n    codeImage: ghcr.io/zgeoff/nixie-code:0.7.0@sha256:${'4'.repeat(64)}\n    computerImage: ghcr.io/zgeoff/nixie-computer:0.7.0@sha256:${'4'.repeat(64)}\n    drawImage: ghcr.io/zgeoff/nixie-render:0.7.0@sha256:${'4'.repeat(64)}\n    modelGuestImage: oven/bun:1-slim@sha256:${'4'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'6'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'7'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'8'.repeat(64)}\n`,
  );

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [{ tag: '@zgeoff/atc@4.3.0' }],
        'zgeoff/impz': [{ tag: 'v1.0.1' }],
        'zgeoff/nixie': [{ tag: 'v0.7.0' }],
        'zgeoff/pepys': [{ tag: 'v0.4.0' }],
        'zgeoff/stickybeak': [{ tag: 'v0.1.0' }],
        'zgeoff/boxxy': [{ tag: '@boxxy/cli@0.2.0' }],
        'zgeoff/auto-mode': [{ tag: 'auto-mode-v0.19.3' }],
        'zgeoff/noslop': [{ tag: '@noslop/cli@0.4.0' }],
        'openai/codex': [{ tag: 'rust-v0.172.0' }],
      },
    }),
  );

  const bumps = await readReleaseBumps(ctx.root, stub.run);

  expect(bumps).toStrictEqual([]);
});

test('it fails on a missing pin before it reads a release', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images/agent/Dockerfile'),
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'2'.repeat(64)}\n`,
  );

  await writeFile(join(ctx.root, 'nixos/packages/atc.nix'), '  version = "4.3.0";\n');

  await writeFile(
    join(ctx.root, 'images/atc-gateway/versions.env'),
    'ATC_RELEASE=@zgeoff/atc@4.3.0\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/hosts/geoffcloud/configuration.nix'),
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'1'.repeat(64)}";\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/Pulumi.prod.yaml'),
    `    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'3'.repeat(64)}\n    codeImage: ghcr.io/zgeoff/nixie-code:0.7.0@sha256:${'4'.repeat(64)}\n    computerImage: ghcr.io/zgeoff/nixie-computer:0.7.0@sha256:${'4'.repeat(64)}\n    drawImage: ghcr.io/zgeoff/nixie-render:0.7.0@sha256:${'4'.repeat(64)}\n    modelGuestImage: oven/bun:1-slim@sha256:${'4'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'6'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'7'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'8'.repeat(64)}\n`,
  );

  const stub = buildStubRunner(buildStubReleaseGH({}));

  const bumps = await readReleaseBumps(ctx.root, stub.run);

  expect(bumps).toStrictEqual(
    new Error(
      String.raw`images/agent/Dockerfile has 0 lines that match '^ARG ATC_VERSION=(?<version>\d+\.\d+\.\d+(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*))*)?)$', want 1`,
    ),
  );

  expect(stub.calls).toStrictEqual([]);
});

test('it fails on a doubled pin', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images/agent/Dockerfile'),
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'2'.repeat(64)}\nARG ATC_VERSION=4.3.0\nARG BOXXY_CLI_VERSION=0.2.0\nARG STICKYBEAK_CLI_VERSION=0.1.0\nARG NOSLOP_VERSION=0.4.0\nARG AUTO_MODE_VERSION=0.19.3\nARG CODEX_VERSION=0.172.0\n`,
  );

  await writeFile(join(ctx.root, 'nixos/packages/atc.nix'), '  version = "4.3.0";\n');

  await writeFile(
    join(ctx.root, 'images/atc-gateway/versions.env'),
    'ATC_RELEASE=@zgeoff/atc@4.3.0\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/hosts/geoffcloud/configuration.nix'),
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'1'.repeat(64)}";\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/Pulumi.prod.yaml'),
    `    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'3'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.6.2@sha256:${'5'.repeat(64)}\n    codeImage: ghcr.io/zgeoff/nixie-code:0.7.0@sha256:${'4'.repeat(64)}\n    computerImage: ghcr.io/zgeoff/nixie-computer:0.7.0@sha256:${'4'.repeat(64)}\n    drawImage: ghcr.io/zgeoff/nixie-render:0.7.0@sha256:${'4'.repeat(64)}\n    modelGuestImage: oven/bun:1-slim@sha256:${'4'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'6'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'7'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'8'.repeat(64)}\n`,
  );

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [{ tag: '@zgeoff/atc@4.3.0' }],
        'zgeoff/impz': [{ tag: 'v1.0.1' }],
      },
    }),
  );

  const bumps = await readReleaseBumps(ctx.root, stub.run);

  expect(bumps).toStrictEqual(
    new Error(
      String.raw`infra/Pulumi.prod.yaml has 2 lines that match '^ +image: ghcr\.io\/zgeoff\/stickybeak:(?<version>\d+\.\d+\.\d+)@(?<digest>sha256:[0-9a-f]{64})$', want 1`,
    ),
  );

  expect(stub.calls).toStrictEqual([]);
});

test('it fails when a repository has no release of its form', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images/agent/Dockerfile'),
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'2'.repeat(64)}\nARG ATC_VERSION=4.3.0\nARG BOXXY_CLI_VERSION=0.2.0\nARG STICKYBEAK_CLI_VERSION=0.1.0\nARG NOSLOP_VERSION=0.4.0\nARG AUTO_MODE_VERSION=0.19.3\nARG CODEX_VERSION=0.172.0\n`,
  );

  await writeFile(join(ctx.root, 'nixos/packages/atc.nix'), '  version = "4.3.0";\n');

  await writeFile(
    join(ctx.root, 'images/atc-gateway/versions.env'),
    'ATC_RELEASE=@zgeoff/atc@4.3.0\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/hosts/geoffcloud/configuration.nix'),
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'1'.repeat(64)}";\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/Pulumi.prod.yaml'),
    `    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'3'.repeat(64)}\n    codeImage: ghcr.io/zgeoff/nixie-code:0.7.0@sha256:${'4'.repeat(64)}\n    computerImage: ghcr.io/zgeoff/nixie-computer:0.7.0@sha256:${'4'.repeat(64)}\n    drawImage: ghcr.io/zgeoff/nixie-render:0.7.0@sha256:${'4'.repeat(64)}\n    modelGuestImage: oven/bun:1-slim@sha256:${'4'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'6'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'7'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'8'.repeat(64)}\n`,
  );

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [{ tag: '@zgeoff/atc@4.3.0' }],
        'zgeoff/impz': [],
      },
    }),
  );

  const bumps = await readReleaseBumps(ctx.root, stub.run);

  expect(bumps).toStrictEqual(new Error('zgeoff/impz has no release tagged vX.Y.Z'));
});

test('it gives the gh error when a release list fails', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images/agent/Dockerfile'),
    `FROM ghcr.io/zgeoff/imp-base:1.0.1@sha256:${'2'.repeat(64)}\nARG ATC_VERSION=4.3.0\nARG BOXXY_CLI_VERSION=0.2.0\nARG STICKYBEAK_CLI_VERSION=0.1.0\nARG NOSLOP_VERSION=0.4.0\nARG AUTO_MODE_VERSION=0.19.3\nARG CODEX_VERSION=0.172.0\n`,
  );

  await writeFile(join(ctx.root, 'nixos/packages/atc.nix'), '  version = "4.3.0";\n');

  await writeFile(
    join(ctx.root, 'images/atc-gateway/versions.env'),
    'ATC_RELEASE=@zgeoff/atc@4.3.0\n',
  );

  await writeFile(
    join(ctx.root, 'nixos/hosts/geoffcloud/configuration.nix'),
    `    image = "ghcr.io/zgeoff/imp-host:1.0.1@sha256:${'1'.repeat(64)}";\n`,
  );

  await writeFile(
    join(ctx.root, 'infra/Pulumi.prod.yaml'),
    `    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'3'.repeat(64)}\n    codeImage: ghcr.io/zgeoff/nixie-code:0.7.0@sha256:${'4'.repeat(64)}\n    computerImage: ghcr.io/zgeoff/nixie-computer:0.7.0@sha256:${'4'.repeat(64)}\n    drawImage: ghcr.io/zgeoff/nixie-render:0.7.0@sha256:${'4'.repeat(64)}\n    modelGuestImage: oven/bun:1-slim@sha256:${'4'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'6'.repeat(64)}\n    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'7'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'8'.repeat(64)}\n`,
  );

  const stub = buildStubRunner((call) =>
    call.argv[0] === 'gh'
      ? { exitCode: 1, stderr: 'HTTP 401: Bad credentials (https://api.github.com/graphql)\n' }
      : undefined,
  );

  const bumps = await readReleaseBumps(ctx.root, stub.run);

  expect(bumps).toStrictEqual(
    new Error('HTTP 401: Bad credentials (https://api.github.com/graphql)'),
  );
});
