import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Glob } from 'bun';
import { z } from 'zod';
import { collectFlakeOutsidePaths } from './collect-flake-outside-paths.ts';
import { parseHostInputs } from './parse-host-inputs.ts';
import { readHomeNixReads } from './src/test-utils/read-home-nix-reads.ts';

function setupTest() {
  const root = join(import.meta.dir, '..');
  const hostInputs = parseHostInputs(readFileSync(join(root, 'scripts/host-inputs.txt'), 'utf8'));
  const globsSchema = z.object({ 'run-when-changed': z.array(z.string()) });
  const nixosChecksSchema = z.object({ 'nixos-checks': globsSchema });
  const ciSchema = z.object({ 'slow-tests': nixosChecksSchema });
  const ciText = readFileSync(join(root, '.github/ci.yml'), 'utf8');
  const ci = ciSchema.parse(Bun.YAML.parse(ciText));
  const nixPaths = [...new Glob('nixos/**/*.nix').scanSync({ cwd: root })];

  const nixFiles = nixPaths
    .filter((path) => !path.startsWith('nixos/checks/'))
    .map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') }));

  return { hostInputs, checkGlobs: ci['slow-tests']['nixos-checks']['run-when-changed'], nixFiles };
}

test('#parseHostInputs splits the lines into pathspecs, exclusions and line inputs and drops comments', () => {
  const inputs = parseHostInputs(
    '# a comment\nnixos\n:(exclude)nixos/checks\n\n  provider  \ninfra/stack.yaml =~ ^salt:\n',
  );

  expect(inputs).toStrictEqual({
    includes: ['nixos', 'provider'],
    excludes: ['nixos/checks'],
    lines: [{ path: 'infra/stack.yaml', pattern: '^salt:' }],
  });
});

test('#collectFlakeOutsidePaths names the paths beyond nixos a module reads and skips comments', () => {
  const paths = collectFlakeOutsidePaths([
    {
      path: 'nixos/modules/drift-check.nix',
      text: [
        `cp \${../../scripts/run.sh} $out`,
        'root = ../../provider;',
        'import ../topology.nix;',
        '# the checks read ../scripts/src/test-utils/shell',
        'callPackage ../packages/pulumi.nix',
      ].join('\n'),
    },
    {
      path: 'nixos/hosts/geoffcloud/configuration.nix',
      text: 'keyFiles = [ ../../keys/owner.pub ];',
    },
  ]);

  expect(paths).toStrictEqual(['provider', 'scripts/run.sh']);
});

test('it covers every path the flake reads beyond nixos with a host input', () => {
  const ctx = setupTest();

  const missed = collectFlakeOutsidePaths(ctx.nixFiles).filter((path) => {
    const covered = ctx.hostInputs.includes.some(
      (input) => path === input || path.startsWith(`${input}/`),
    );

    return !covered && !ctx.hostInputs.lines.some((input) => input.path === path);
  });

  expect(missed).toStrictEqual([]);
});

test('it counts a change to the encryption salt line that the drift check embeds', () => {
  const ctx = setupTest();

  expect(ctx.hostInputs.lines).toContainEqual({
    path: 'infra/Pulumi.prod.yaml',
    pattern: '^encryptionsalt:',
  });
});

test.each([
  ['    "zod": ["zod@4.6.7", "", {}, "sha512-a"],', true],
  ['    "@orpc/server": ["@orpc/server@1.17.4", "", {}, "sha512-a"],', true],
  ['    "@hexagon/base64": ["@hexagon/base64@1.1.28", "", {}, "sha512-a"],', true],
  ['    "@heynixie/contract": ["@heynixie/contract@0.1.0", "", {}, "sha512-a"],', true],
  ['    "@heynixie/pulumi-k8s": ["@heynixie/pulumi-k8s@0.1.0", "", {}, "sha512-a"],', false],
])('it reads the bun.lock line %s as a host input: %p', (line, isInput) => {
  const ctx = setupTest();
  const lock = ctx.hostInputs.lines.find((input) => input.path === 'bun.lock');

  expect(new RegExp(lock?.pattern ?? '', 'u').test(line)).toBe(isInput);
});

test('it leaves the checks and the home server out of the host inputs', () => {
  const ctx = setupTest();

  expect(ctx.hostInputs.excludes).toStrictEqual([
    'nixos/checks',
    'nixos/hosts/geoffcloud-home',
    'nixos/modules/github-mirror.nix',
    'nixos/modules/github-mirror.sh',
    'nixos/modules/pc-backup.nix',
  ]);
});

test('it names an excluded module in no file but the home server’s and the module itself', () => {
  const ctx = setupTest();

  const naming = ctx.nixFiles
    .filter((file) => /(?:github-mirror\.(?:nix|sh)|pc-backup\.nix)\b/u.test(file.text))
    .map((file) => file.path)
    .toSorted();

  expect(naming).toStrictEqual([
    'nixos/hosts/geoffcloud-home/configuration.nix',
    'nixos/modules/github-mirror.nix',
  ]);
});

test('it lists only host inputs that the nixos-checks job reruns on', () => {
  const ctx = setupTest();

  const watched = new Set(ctx.checkGlobs);

  const unwatched = ctx.hostInputs.includes.filter(
    (input) => !watched.has(input) && !watched.has(`${input}/**`),
  );

  expect(unwatched).toStrictEqual([]);
});

test('it covers every path the home server reads with a home input', () => {
  const root = join(import.meta.dir, '..');
  const inputs = parseHostInputs(readFileSync(join(root, 'scripts/home-inputs.txt'), 'utf8'));
  const reads = readHomeNixReads(root);

  const missed = reads.filter((path) => {
    const isUnder = (input: string) => path === input || path.startsWith(`${input}/`);
    const isCovered = inputs.includes.some(isUnder) && !inputs.excludes.some(isUnder);

    return !isCovered && !inputs.lines.some((input) => input.path === path);
  });

  // a sanity check that the walk reached past the files flake.nix lists
  expect(reads).toIncludeAllMembers([
    'nixos/hosts/geoffcloud/base.nix',
    'nixos/flake.lock',
    'nixos/hosts/geoffcloud/configuration.nix',
    'nixos/modules/atc-daemon.nix',
    'nixos/packages/impd-db-tools/restore-impd-db.sh',
    'packages/topology/constants.json',
  ]);

  expect(missed).toStrictEqual([]);
});

// a file that only another host reads would switch the home server for nothing, and turn the run red
// while the server is off
test('it counts no file that the home server never reads as a home input', () => {
  const root = join(import.meta.dir, '..');
  const inputs = parseHostInputs(readFileSync(join(root, 'scripts/home-inputs.txt'), 'utf8'));

  const reads = new Set(readHomeNixReads(root));

  const files = [...new Glob('nixos/**/*').scanSync({ cwd: root })];

  const unread = files.filter((path) => {
    const isUnder = (input: string) => path === input || path.startsWith(`${input}/`);

    return inputs.includes.some(isUnder) && !inputs.excludes.some(isUnder) && !reads.has(path);
  });

  expect(unread).toStrictEqual([]);
});

test("it counts only the imp-host pin of geoffcloud's config as a home input", () => {
  const root = join(import.meta.dir, '..');
  const inputs = parseHostInputs(readFileSync(join(root, 'scripts/home-inputs.txt'), 'utf8'));

  expect(inputs.lines).toStrictEqual([
    {
      path: 'nixos/hosts/geoffcloud/configuration.nix',
      pattern: String.raw`ghcr\.io/zgeoff/imp-host:`,
    },
  ]);
});
