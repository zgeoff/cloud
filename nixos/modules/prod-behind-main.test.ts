import { expect, test } from 'bun:test';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

// a local origin with a main, the state and textfile folders, and a git that commits at a set time
async function setupTest() {
  const gitEnv = {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture Author',
    GIT_AUTHOR_EMAIL: 'author@example.com',
    GIT_COMMITTER_NAME: 'Fixture Author',
    GIT_COMMITTER_EMAIL: 'author@example.com',
  };

  const temp = createTempDir('prod-behind-main-');
  const origin = join(temp.path, 'origin');
  const state = join(temp.path, 'state');
  const textfile = join(temp.path, 'textfile');
  const staging = join(temp.path, 'staging');

  await mkdir(origin);
  await mkdir(state);
  await mkdir(textfile);
  await mkdir(staging);

  const git = async (args: readonly string[], dateSeconds = 1_700_000_000) => {
    const date = `@${dateSeconds} +0000`;

    const process = Bun.spawn(['git', '-C', origin, ...args], {
      env: { ...gitEnv, PATH: Bun.env['PATH'], GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      stdout: 'pipe',
      stderr: 'pipe',
    });

    await process.exited;

    const text = await new Response(process.stdout).text();

    return text.trim();
  };

  await git(['init', '-q', '-b', 'main']);
  await git(['config', 'maintenance.auto', 'false']);

  const commit = async (path: string, dateSeconds: number) => {
    await mkdir(join(origin, path, '..'), { recursive: true });
    await writeFile(join(origin, path), `${dateSeconds}\n`);
    await git(['add', '-A']);
    await git(['commit', '-q', '-m', `change ${path}`], dateSeconds);

    return git(['rev-parse', 'HEAD']);
  };

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'prod-behind-main.sh'),
    args: [],
    commands: ['chmod', 'date', 'git', 'mktemp', 'mv', 'rm', 'sed'],
    env: {
      ...gitEnv,
      REPO_URL: origin,
      STATE_DIR: state,
      STAGING_DIR: staging,
      TEXTFILE_DIR: textfile,
      PULUMI_INPUTS_FILE: join(import.meta.dir, '..', '..', 'scripts', 'pulumi-inputs.txt'),
    },
    textfile,
    staging,
    git,
    commit,
    tag: (revision: string) => git(['tag', '-f', 'deployed/prod', revision]),
    readRecord: () => readFile(join(textfile, 'prod_behind_main.prom'), 'utf8'),

    // the record of a check that ended at lastCheckAtSeconds, with the unapplied commit's time
    toExpectedRecord: (unappliedAtSeconds: number | undefined, lastCheckAtSeconds: number) =>
      [
        ...(unappliedAtSeconds === undefined
          ? []
          : [
              '# HELP prod_unapplied_commit_timestamp_seconds The commit time of the oldest commit on main that changes a Pulumi input and deployed/prod lacks.',
              '# TYPE prod_unapplied_commit_timestamp_seconds gauge',
              `prod_unapplied_commit_timestamp_seconds ${unappliedAtSeconds}`,
            ]),
        '# HELP prod_behind_main_last_check_timestamp_seconds When the check of the prod apply against main last ended.',
        '# TYPE prod_behind_main_last_check_timestamp_seconds gauge',
        `prod_behind_main_last_check_timestamp_seconds ${lastCheckAtSeconds}`,
        '',
      ].join('\n'),
    readLastCheckAtSeconds: (record: string) =>
      Number(
        /^prod_behind_main_last_check_timestamp_seconds (?<seconds>\d+)$/mu.exec(record)?.groups?.[
          'seconds'
        ],
      ),
  };
}

test('it records the commit time of the oldest unapplied commit that changes a Pulumi input', async () => {
  const ctx = await setupTest();
  const applied = await ctx.commit('infra/index.ts', 1_700_000_000);

  await ctx.tag(applied);
  await ctx.commit('docs/notes.md', 1_700_000_100);
  await ctx.commit('deploy/boxxy/main.ts', 1_700_000_200);
  await ctx.commit('packages/topology/constants.json', 1_700_000_300);

  const startedAtSeconds = Math.floor(Date.now() / 1000);

  const result = await runBashScript(ctx);
  const record = await ctx.readRecord();

  const lastCheckAtSeconds = ctx.readLastCheckAtSeconds(record);

  expect({ result, record, lastCheckAtSeconds }).toStrictEqual({
    result: { exitCode: 0, stdout: '', stderr: '' },
    record: ctx.toExpectedRecord(1_700_000_200, lastCheckAtSeconds),
    lastCheckAtSeconds: expect.toSatisfy((seconds: number) => seconds >= startedAtSeconds),
  });
});

test('it records no unapplied commit when only other paths changed after the tag', async () => {
  const ctx = await setupTest();
  const applied = await ctx.commit('infra/index.ts', 1_700_000_000);

  await ctx.tag(applied);
  await ctx.commit('docs/notes.md', 1_700_000_100);

  const result = await runBashScript(ctx);
  const record = await ctx.readRecord();

  expect({ result, record }).toStrictEqual({
    result: { exitCode: 0, stdout: '', stderr: '' },
    record: ctx.toExpectedRecord(undefined, ctx.readLastCheckAtSeconds(record)),
  });
});

test('it follows a tag that moved since its last run', async () => {
  const ctx = await setupTest();
  const applied = await ctx.commit('infra/index.ts', 1_700_000_000);

  await ctx.tag(applied);

  const next = await ctx.commit('sdk/onidel/index.ts', 1_700_000_100);

  await runBashScript(ctx);

  await ctx.tag(next);

  const result = await runBashScript(ctx);
  const record = await ctx.readRecord();

  expect({ result, record }).toStrictEqual({
    result: { exitCode: 0, stdout: '', stderr: '' },
    record: ctx.toExpectedRecord(undefined, ctx.readLastCheckAtSeconds(record)),
  });
});

// git's default history simplification drops a side branch whose merge kept main's tree, as the
// release's decision with --full-history does not
test('it counts a Pulumi input change on a branch whose merge kept the input as it was', async () => {
  const ctx = await setupTest();
  const applied = await ctx.commit('infra/index.ts', 1_700_000_000);

  await ctx.tag(applied);
  await ctx.git(['checkout', '-q', '-b', 'topic']);
  await ctx.commit('infra/stack.ts', 1_700_000_100);
  await ctx.git(['checkout', '-q', 'main']);
  await ctx.git(['merge', '-q', '-s', 'ours', '--no-edit', 'topic'], 1_700_000_200);

  const result = await runBashScript(ctx);
  const record = await ctx.readRecord();

  expect({ result, record }).toStrictEqual({
    result: { exitCode: 0, stdout: '', stderr: '' },
    record: ctx.toExpectedRecord(1_700_000_100, ctx.readLastCheckAtSeconds(record)),
  });
});

test('it fails and keeps the last record when a later fetch fails', async () => {
  const ctx = await setupTest();
  const applied = await ctx.commit('infra/index.ts', 1_700_000_000);

  await ctx.tag(applied);
  await ctx.commit('infra/stack.ts', 1_700_000_100);

  await runBashScript(ctx);

  const before = await ctx.readRecord();

  await ctx.git(['tag', '-d', 'deployed/prod']);

  const result = await runBashScript(ctx);

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr,
    record: await ctx.readRecord(),
    files: await readdir(ctx.textfile),
  }).toStrictEqual({
    exitCode: 128,
    stderr: "fatal: couldn't find remote ref refs/tags/deployed/prod\n",
    record: before,
    files: ['prod_behind_main.prom'],
  });
});

test('it fails and writes no record when the origin has no deployed/prod tag', async () => {
  const ctx = await setupTest();

  await ctx.commit('infra/index.ts', 1_700_000_000);

  const result = await runBashScript(ctx);

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr,
    files: await readdir(ctx.textfile),
  }).toStrictEqual({
    exitCode: 128,
    stderr: "fatal: couldn't find remote ref refs/tags/deployed/prod\n",
    files: [],
  });
});

test('it fails, says so and leaves no staged file when the record cannot be moved in', async () => {
  const ctx = await setupTest();
  const applied = await ctx.commit('infra/index.ts', 1_700_000_000);

  await ctx.tag(applied);

  const missing = join(ctx.tempDirectory, 'missing');

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, TEXTFILE_DIR: missing } });

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr,
    staging: await readdir(ctx.staging),
  }).toStrictEqual({
    exitCode: 1,
    stderr: expect.toSatisfy((text: string) =>
      text.endsWith(`prod-behind-main: recording the lag in ${missing} failed\n`),
    ),
    staging: [],
  });
});
