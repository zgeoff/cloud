import { expect, onTestFinished, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitOrigin, readGitEnv } from '@zgeoff/testing/git';
import { $ } from 'bun';
import { z } from 'zod';

test('it runs lint:nix before a force-push of a nix change rebased onto a moved main', async () => {
  const ctx = await setupTest();

  await $`git switch --quiet -c feature`.env(ctx.env).cwd(ctx.repo).quiet();

  writeFileSync(join(ctx.repo, 'flake.nix'), '{ }\n');

  await $`git add -A && git commit --quiet -m feature && git push --quiet -u origin feature`
    .env(ctx.env)
    .cwd(ctx.repo)
    .quiet();

  await $`git switch --quiet main`.env(ctx.env).cwd(ctx.repo).quiet();

  writeFileSync(join(ctx.repo, 'notes.md'), 'moved\n');

  await $`git add -A && git commit --quiet -m moved && git push --quiet origin main && git switch --quiet feature && git rebase --quiet main`
    .env(ctx.env)
    .cwd(ctx.repo)
    .quiet();

  await $`${ctx.lefthook} run pre-push`.env(ctx.env).cwd(ctx.repo).quiet();

  expect(readFileSync(ctx.ranLog, 'utf8')).toBe(
    'format:check\nlint:nix\ncheck:pulumi-pins\ncheck:topology\ntypecheck\n',
  );
});

test('it skips lint:nix before a force-push of a rebased branch whose moved main changed a nix file', async () => {
  const ctx = await setupTest();

  await $`git switch --quiet -c feature`.env(ctx.env).cwd(ctx.repo).quiet();

  writeFileSync(join(ctx.repo, 'notes.md'), 'feature\n');

  await $`git add -A && git commit --quiet -m feature && git push --quiet -u origin feature`
    .env(ctx.env)
    .cwd(ctx.repo)
    .quiet();

  await $`git switch --quiet main`.env(ctx.env).cwd(ctx.repo).quiet();

  writeFileSync(join(ctx.repo, 'flake.nix'), '{ }\n');

  await $`git add -A && git commit --quiet -m moved && git push --quiet origin main && git switch --quiet feature && git rebase --quiet main`
    .env(ctx.env)
    .cwd(ctx.repo)
    .quiet();

  await $`${ctx.lefthook} run pre-push`.env(ctx.env).cwd(ctx.repo).quiet();

  expect(readFileSync(ctx.ranLog, 'utf8')).toBe(
    'format:check\ncheck:pulumi-pins\ncheck:topology\ntypecheck\n',
  );
});

test('it passes the lint job before a push whose only TypeScript file is one oxlint ignores', async () => {
  const ctx = await setupTest();

  await $`git switch --quiet -c feature`.env(ctx.env).cwd(ctx.repo).quiet();

  // the ignore list alone: loading every rule takes the test past its limit on a busy machine
  const lintConfigSchema = z.looseObject({ ignorePatterns: z.array(z.string()) });
  const lintConfigText = readFileSync(join(import.meta.dir, '.oxlintrc.json'), 'utf8');
  const lintConfig = lintConfigSchema.parse(Bun.JSONC.parse(lintConfigText));

  writeFileSync(
    join(ctx.repo, '.oxlintrc.json'),
    JSON.stringify({ ignorePatterns: lintConfig.ignorePatterns }),
  );

  symlinkSync(join(import.meta.dir, 'node_modules'), join(ctx.repo, 'node_modules'));
  writeFileSync(join(ctx.repo, '.gitignore'), 'node_modules\n');
  mkdirSync(join(ctx.repo, '.claude/hooks'), { recursive: true });
  writeFileSync(join(ctx.repo, '.claude/hooks/start.ts'), 'export {};\n');

  await $`git add -A && git commit --quiet -m feature && git push --quiet -u origin feature`
    .env(ctx.env)
    .cwd(ctx.repo)
    .quiet();

  const result = await $`${ctx.lefthook} run pre-push 2>&1`
    .env(ctx.env)
    .cwd(ctx.repo)
    .nothrow()
    .quiet();

  const output = Bun.stripANSI(result.text());

  expect({
    exitCode: result.exitCode,
    linted: /^[ \t]*✓ lint[ \t]+·/mu.test(output),
    ran: readFileSync(ctx.ranLog, 'utf8'),
  }).toStrictEqual({
    exitCode: 0,
    linted: true,
    ran: 'test:related .claude/hooks/start.ts\n',
  });
});

test('it leaves out each baseline job that one of its own pre-push jobs replaces', async () => {
  const ctx = await setupTest();

  await $`git switch --quiet -c feature`.env(ctx.env).cwd(ctx.repo).quiet();

  copyFileSync(join(import.meta.dir, 'lefthook.yml'), join(ctx.repo, 'lefthook.yml'));

  const bin = join(ctx.repo, 'node_modules', '.bin');

  // the jobs' commands do nothing here: running each real check takes the test past its limit on a
  // busy machine
  mkdirSync(bin, { recursive: true });

  symlinkSync(
    join(import.meta.dir, 'node_modules', '@zgeoff'),
    join(ctx.repo, 'node_modules', '@zgeoff'),
  );

  writeFileSync(join(bin, 'diet'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(bin, 'oxlint'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(ctx.repo, '.gitignore'), 'node_modules\n');

  await $`git add -A && git commit --quiet -m feature && git push --quiet -u origin feature`
    .env(ctx.env)
    .cwd(ctx.repo)
    .quiet();

  const result = await $`${ctx.lefthook} run pre-push 2>&1`
    .env(ctx.env)
    .cwd(ctx.repo)
    .nothrow()
    .quiet();

  const output = Bun.stripANSI(result.text());

  const excluded = [...output.matchAll(/^[ \t]*○ (?<job>chex-\S+)[ \t]+· name[ \t]*$/gmu)].map(
    (match) => match.groups?.['job'],
  );

  expect({ exitCode: result.exitCode, excluded }).toStrictEqual({
    exitCode: 0,
    excluded: ['chex-format:check', 'chex-lint', 'chex-typecheck', 'chex-test'],
  });
});

test('it runs no typecheck before a commit', async () => {
  const ctx = await setupTest();

  const bin = join(ctx.ranLog, '..', 'bin');

  copyFileSync(join(import.meta.dir, 'lefthook.yml'), join(ctx.repo, 'lefthook.yml'));

  const packageBin = join(ctx.repo, 'node_modules', '.bin');

  // the jobs' commands do nothing here, as the test reads only which jobs run
  mkdirSync(packageBin, { recursive: true });

  symlinkSync(
    join(import.meta.dir, 'node_modules', '@zgeoff'),
    join(ctx.repo, 'node_modules', '@zgeoff'),
  );

  writeFileSync(join(packageBin, 'diet'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(packageBin, 'oxlint'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(packageBin, 'oxfmt'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(packageBin, 'format-codemod'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(ctx.repo, '.gitignore'), 'node_modules\n');
  writeFileSync(join(ctx.repo, 'feature.ts'), 'export {};\n');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gitleaks'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  await $`git add -A`.env(ctx.env).cwd(ctx.repo).quiet();

  const result = await $`${ctx.lefthook} run pre-commit 2>&1`
    .env({ ...ctx.env, PATH: `${bin}:${process.env['PATH'] ?? ''}` })
    .cwd(ctx.repo)
    .nothrow()
    .quiet();

  const output = Bun.stripANSI(result.text());

  expect({
    exitCode: result.exitCode,
    chexTypecheck: output.includes('chex-typecheck'),
    ran: existsSync(ctx.ranLog),
  }).toStrictEqual({ exitCode: 0, chexTypecheck: false, ran: false });
});

test('it fails a push with the guard message when the chex baseline is not installed', async () => {
  const ctx = await setupTest();

  await $`git switch --quiet -c feature`.env(ctx.env).cwd(ctx.repo).quiet();

  copyFileSync(join(import.meta.dir, 'lefthook.yml'), join(ctx.repo, 'lefthook.yml'));

  await $`git add -A && git commit --quiet -m feature && git push --quiet -u origin feature`
    .env(ctx.env)
    .cwd(ctx.repo)
    .quiet();

  const result = await $`${ctx.lefthook} run pre-push 2>&1`
    .env(ctx.env)
    .cwd(ctx.repo)
    .nothrow()
    .quiet();

  expect(result.exitCode).toBe(1);

  expect(Bun.stripANSI(result.text())).toInclude(
    'node_modules/@zgeoff/chex/lefthook.yml is missing',
  );
});

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'lefthook-'));

  onTestFinished(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  // strips GIT_* and host git config, so the fixture never reads the repository running the test,
  // and LEFTHOOK_*, so a caller's lefthook settings never change which jobs run
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]: readonly [string, string | undefined]) =>
          !name.startsWith('GIT_') && !name.startsWith('LEFTHOOK'),
      ),
    ),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };

  const origin = await createGitOrigin(readGitEnv(directory));

  const upstream = origin.path;
  const repo = join(directory, 'work');
  const ranLog = join(directory, 'ran.log');

  // the kit's origin turns off auto maintenance, and so does the clone: a commit's or a push's
  // detached repack could still write into it while the test's cleanup removes it
  await $`git clone --quiet --template= ${upstream} ${repo}`.env(env).quiet();

  await $`git config user.name cloud && git config user.email cloud@example.com && git config commit.gpgsign false && git config tag.gpgsign false && git config maintenance.auto false`
    .env(env)
    .cwd(repo)
    .quiet();

  const jobSchema = z.looseObject({ name: z.string() });
  const hookSchema = z.looseObject({ jobs: z.array(jobSchema) });
  const configSchema = z.looseObject({ 'pre-commit': hookSchema, 'pre-push': hookSchema });
  const configText = readFileSync(join(import.meta.dir, 'lefthook.yml'), 'utf8');
  const { extends: _, ...config } = configSchema.parse(Bun.YAML.parse(configText));

  const keepOwnJobs = (hook: z.infer<typeof hookSchema>) => ({
    ...hook,
    jobs: hook.jobs.filter((job) => job.name !== 'chex-baseline'),
  });

  // the chex baseline and its guard read node_modules, which the fixture lacks, so it keeps cloud's
  // own jobs
  writeFileSync(
    join(repo, 'lefthook.yml'),
    Bun.YAML.stringify({
      ...config,
      'pre-commit': keepOwnJobs(config['pre-commit']),
      'pre-push': keepOwnJobs(config['pre-push']),
    }),
  );

  // each script a pre-push job runs records its name; files:branch is the real one
  const recorders = ['format:check', 'check:pulumi-pins', 'check:topology', 'typecheck'].map(
    (name): [string, string] => [name, `echo ${name} >> ${ranLog}`],
  );

  writeFileSync(
    join(repo, 'package.json'),
    `${JSON.stringify({
      scripts: {
        'files:branch': `bun ${join(import.meta.dir, 'scripts', 'read-branch-files.ts')}`,
        ...Object.fromEntries(recorders),
      },
    })}\n`,
  );

  // the jobs that run a file of cloud's rather than a package script record their name the same way
  mkdirSync(join(repo, 'scripts'));

  writeFileSync(
    join(repo, 'scripts/lint.ts'),
    `import { appendFileSync } from 'node:fs';\n\nappendFileSync(${JSON.stringify(ranLog)}, \`lint:\${Bun.argv[2]}\\n\`);\n`,
  );

  writeFileSync(
    join(repo, 'scripts/check-sdk.ts'),
    `import { appendFileSync } from 'node:fs';\n\nappendFileSync(${JSON.stringify(ranLog)}, 'check:sdk\\n');\n`,
  );

  writeFileSync(
    join(repo, 'scripts/check-provider.ts'),
    `import { appendFileSync } from 'node:fs';\n\nappendFileSync(${JSON.stringify(ranLog)}, 'provider:check\\n');\n`,
  );

  writeFileSync(
    join(repo, 'scripts/run-related-tests.ts'),
    `import { appendFileSync } from 'node:fs';\n\nappendFileSync(${JSON.stringify(ranLog)}, \`test:related \${Bun.argv.slice(2).join(' ')}\\n\`);\n`,
  );

  await $`git add -A && git commit --quiet -m initial && git push --quiet origin main && git remote set-head origin main`
    .env(env)
    .cwd(repo)
    .quiet();

  return { repo, env, ranLog, lefthook: join(import.meta.dir, 'node_modules', '.bin', 'lefthook') };
}
