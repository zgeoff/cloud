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

  await mkdir(origin);
  await mkdir(state);
  await mkdir(textfile);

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
    commands: ['chmod', 'date', 'git', 'head', 'mktemp', 'mv', 'rm'],
    env: { ...gitEnv, REPO_URL: origin, STATE_DIR: state, TEXTFILE_DIR: textfile },
    textfile,
    commit,
    tag: (revision: string) => git(['tag', '-f', 'deployed/prod', revision]),
    readRecord: () => readFile(join(textfile, 'prod_behind_main.prom'), 'utf8'),
  };
}

test('it records the commit time of the oldest unapplied commit that changes a Pulumi input', async () => {
  const ctx = await setupTest();
  const applied = await ctx.commit('infra/index.ts', 1_700_000_000);

  await ctx.tag(applied);
  await ctx.commit('docs/notes.md', 1_700_000_100);
  await ctx.commit('deploy/boxxy/main.ts', 1_700_000_200);
  await ctx.commit('packages/topology/constants.json', 1_700_000_300);

  const before = Math.floor(Date.now() / 1000);

  const result = await runBashScript(ctx);
  const record = await ctx.readRecord();

  const lastCheck = Number(
    /^prod_behind_main_last_check_timestamp_seconds (?<seconds>\d+)$/mu.exec(record)?.groups?.[
      'seconds'
    ],
  );

  expect({ result, record, lastCheck }).toStrictEqual({
    result: { exitCode: 0, stdout: '', stderr: '' },
    record: [
      '# HELP prod_unapplied_commit_timestamp_seconds The commit time of the oldest commit on main that changes a Pulumi input and deployed/prod lacks.',
      '# TYPE prod_unapplied_commit_timestamp_seconds gauge',
      'prod_unapplied_commit_timestamp_seconds 1700000200',
      '# HELP prod_behind_main_last_check_timestamp_seconds When the check of the prod apply against main last ended.',
      '# TYPE prod_behind_main_last_check_timestamp_seconds gauge',
      `prod_behind_main_last_check_timestamp_seconds ${lastCheck}`,
      '',
    ].join('\n'),
    lastCheck: expect.toSatisfy((value: number) => value >= before),
  });
});

test('it records no unapplied commit when only other paths changed after the tag', async () => {
  const ctx = await setupTest();
  const applied = await ctx.commit('infra/index.ts', 1_700_000_000);

  await ctx.tag(applied);
  await ctx.commit('docs/notes.md', 1_700_000_100);

  await runBashScript(ctx);

  const record = await ctx.readRecord();

  expect(record).not.toInclude('prod_unapplied_commit_timestamp_seconds');
});

test('it follows a tag that moved since its last run', async () => {
  const ctx = await setupTest();
  const applied = await ctx.commit('infra/index.ts', 1_700_000_000);

  await ctx.tag(applied);

  const next = await ctx.commit('sdk/onidel/index.ts', 1_700_000_100);

  await runBashScript(ctx);

  await ctx.tag(next);

  await runBashScript(ctx);

  const record = await ctx.readRecord();

  expect(record).not.toInclude('prod_unapplied_commit_timestamp_seconds');
});

test('it fails and leaves the record and no temporary file when the origin has no deployed/prod tag', async () => {
  const ctx = await setupTest();

  await ctx.commit('infra/index.ts', 1_700_000_000);

  const result = await runBashScript(ctx);

  expect({ exitCode: result.exitCode, files: await readdir(ctx.textfile) }).toStrictEqual({
    exitCode: expect.toSatisfy((code: number) => code !== 0),
    files: [],
  });
});
