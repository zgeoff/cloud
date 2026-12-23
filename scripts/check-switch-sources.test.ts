import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { readGitEnv, runGit } from '@zgeoff/testing/git';
import { createSwitchCommit } from './src/test-utils/create-switch-commit.ts';

async function setupTest() {
  const temp = createTempDir('check-switch-sources-');
  const repo = join(temp.path, 'repo');
  const gitEnv = readGitEnv(join(temp.path, 'home'));

  await runGit(temp.path, gitEnv, ['init', '-q', '-b', 'main', repo]);
  await runGit(repo, gitEnv, ['config', 'maintenance.auto', 'false']);

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'check-switch-sources.sh'),
    cwd: repo,
    commands: ['bash', 'dirname', 'git', 'grep', 'jq', 'paste'],
    env: { GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    commit: (files: Readonly<Record<string, string>>) => createSwitchCommit(repo, gitEnv, files),
  };
}

test("it passes with no output a change to the gateway's route", async () => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix': [
      '    image = "ghcr.io/zgeoff/imp-host:9.0.0@sha256:aaaa";',
      '    impRegistryImage = "ghcr.io/zgeoff/imp-base:9.0.0@sha256:bbbb";',
      '    services.model-gateway.enable = true;',
      '',
    ].join('\n'),
  });

  const head = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': [
      '    image = "ghcr.io/zgeoff/imp-host:9.0.0@sha256:aaaa";',
      '    impRegistryImage = "ghcr.io/zgeoff/imp-base:9.0.0@sha256:bbbb";',
      '    services.model-gateway.enable = false;',
      '',
    ].join('\n'),
  });

  const result = await runBashScript({ ...ctx, args: [running, head] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: '',
  });
});

test('it holds a change to the imp input in the flake', async () => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix': [
      '    image = "ghcr.io/zgeoff/imp-host:9.0.0@sha256:aaaa";',
      '    impRegistryImage = "ghcr.io/zgeoff/imp-base:9.0.0@sha256:bbbb";',
      '    services.model-gateway.enable = true;',
      '',
    ].join('\n'),
  });

  const head = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/1234abcd";\n',
  });

  const result = await runBashScript({ ...ctx, args: [running, head] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr:
      "held: the change moves the imp pin; review the release notes, then switch by hand, which copies impd's database first\n",
  });
});

test('it holds a change to the imp entry of the lock', async () => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix': [
      '    image = "ghcr.io/zgeoff/imp-host:9.0.0@sha256:aaaa";',
      '    impRegistryImage = "ghcr.io/zgeoff/imp-base:9.0.0@sha256:bbbb";',
      '    services.model-gateway.enable = true;',
      '',
    ].join('\n'),
  });

  const head = await ctx.commit({
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"1234abcd"}}}}\n',
  });

  const result = await runBashScript({ ...ctx, args: [running, head] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr:
      "held: the change moves the imp pin; review the release notes, then switch by hand, which copies impd's database first\n",
  });
});

test('it passes a change to another entry of the lock', async () => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock':
      '{"nodes":{"imp":{"locked":{"rev":"091d533e"}},"nixpkgs":{"locked":{"rev":"abc"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix': [
      '    image = "ghcr.io/zgeoff/imp-host:9.0.0@sha256:aaaa";',
      '    impRegistryImage = "ghcr.io/zgeoff/imp-base:9.0.0@sha256:bbbb";',
      '    services.model-gateway.enable = true;',
      '',
    ].join('\n'),
  });

  const head = await ctx.commit({
    'nixos/flake.lock':
      '{"nodes":{"imp":{"locked":{"rev":"091d533e"}},"nixpkgs":{"locked":{"rev":"def"}}}}\n',
  });

  const result = await runBashScript({ ...ctx, args: [running, head] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: '',
  });
});

test('it holds a change to the imp-host image pin', async () => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix': [
      '    image = "ghcr.io/zgeoff/imp-host:9.0.0@sha256:aaaa";',
      '    impRegistryImage = "ghcr.io/zgeoff/imp-base:9.0.0@sha256:bbbb";',
      '    services.model-gateway.enable = true;',
      '',
    ].join('\n'),
  });

  const head = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': [
      '    image = "ghcr.io/zgeoff/imp-host:9.1.0@sha256:aaaa";',
      '    impRegistryImage = "ghcr.io/zgeoff/imp-base:9.0.0@sha256:bbbb";',
      '    services.model-gateway.enable = true;',
      '',
    ].join('\n'),
  });

  const result = await runBashScript({ ...ctx, args: [running, head] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr:
      "held: the change moves the imp pin; review the release notes, then switch by hand, which copies impd's database first\n",
  });
});

test('it holds a change to the imp-base image pin', async () => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix': [
      '    image = "ghcr.io/zgeoff/imp-host:9.0.0@sha256:aaaa";',
      '    impRegistryImage = "ghcr.io/zgeoff/imp-base:9.0.0@sha256:bbbb";',
      '    services.model-gateway.enable = true;',
      '',
    ].join('\n'),
  });

  const head = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': [
      '    image = "ghcr.io/zgeoff/imp-host:9.0.0@sha256:aaaa";',
      '    impRegistryImage = "ghcr.io/zgeoff/imp-base:9.1.0@sha256:bbbb";',
      '    services.model-gateway.enable = true;',
      '',
    ].join('\n'),
  });

  const result = await runBashScript({ ...ctx, args: [running, head] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr:
      "held: the change moves the imp pin; review the release notes, then switch by hand, which copies impd's database first\n",
  });
});

test('it holds a change to the disk layout and the datasets, naming both files', async () => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix': [
      '    image = "ghcr.io/zgeoff/imp-host:9.0.0@sha256:aaaa";',
      '    impRegistryImage = "ghcr.io/zgeoff/imp-base:9.0.0@sha256:bbbb";',
      '    services.model-gateway.enable = true;',
      '',
    ].join('\n'),
    'nixos/hosts/geoffcloud/disko.nix': 'disk = 1;\n',
    'nixos/modules/tank-cloud.nix': 'tank = 1;\n',
  });

  const head = await ctx.commit({
    'nixos/hosts/geoffcloud/disko.nix': 'disk = 2;\n',
    'nixos/modules/tank-cloud.nix': 'tank = 2;\n',
  });

  const result = await runBashScript({ ...ctx, args: [running, head] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr:
      "held: the change touches the disk layout or the ZFS datasets (nixos/hosts/geoffcloud/disko.nix nixos/modules/tank-cloud.nix); get the owner's approval for a disk snapshot first, then switch by hand\n",
  });
});

test('it holds a change that moves imp and the disk layout with both reasons', async () => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix': [
      '    image = "ghcr.io/zgeoff/imp-host:9.0.0@sha256:aaaa";',
      '    impRegistryImage = "ghcr.io/zgeoff/imp-base:9.0.0@sha256:bbbb";',
      '    services.model-gateway.enable = true;',
      '',
    ].join('\n'),
    'nixos/modules/imp-dataset-key.nix': 'key = 1;\n',
  });

  const head = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/1234abcd";\n',
    'nixos/modules/imp-dataset-key.nix': 'key = 2;\n',
  });

  const result = await runBashScript({ ...ctx, args: [running, head] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr: [
      "held: the change moves the imp pin; review the release notes, then switch by hand, which copies impd's database first",
      "held: the change touches the disk layout or the ZFS datasets (nixos/modules/imp-dataset-key.nix); get the owner's approval for a disk snapshot first, then switch by hand",
      '',
    ].join('\n'),
  });
});

test('it holds when git cannot read a commit it compares', async () => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:9.0.0";\n',
  });

  const result = await runBashScript({
    ...ctx,
    args: [running, '0000000000000000000000000000000000000000'],
  });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr: [
      "fatal: path 'nixos/flake.nix' exists on disk, but not in '0000000000000000000000000000000000000000'",
      `held: git could not read the imp pins at ${running} and 0000000000000000000000000000000000000000, so the switch cannot tell whether imp moves`,
      '',
    ].join('\n'),
  });
});

test('it fails with a usage error when it gets one argument', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['abc'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: check-switch-sources.sh <running commit> <revision>\n',
  });
});
