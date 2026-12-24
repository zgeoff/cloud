import { expect, mock, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExitError } from './exit-error.ts';
import { runAgentImageBuild } from './run-agent-image-build.ts';
import { buildRealProgramHandler } from './src/test-utils/build-real-program-handler.ts';
import { buildStubImp } from './src/test-utils/build-stub-imp.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { createSeededGitOrigin } from './src/test-utils/create-seeded-git-origin.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'run-agent-image-build-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  const repo = await createSeededGitOrigin(directory);

  const work = join(directory, 'work');

  await mkdir(work);

  return { repo, work };
}

test('it builds from the commit’s archive of the image, the scripts and the Bun pin only, and returns the digest', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.repo.seed, 'images/agent'), { recursive: true });
  await mkdir(join(ctx.repo.seed, 'scripts'));
  await writeFile(join(ctx.repo.seed, 'images/agent/Dockerfile'), 'FROM committed\n');
  await writeFile(join(ctx.repo.seed, 'scripts/check-agent-image.ts'), 'check\n');
  await writeFile(join(ctx.repo.seed, '.bun-version'), '1.4.9\n');
  await writeFile(join(ctx.repo.seed, 'README'), 'outside the archive\n');

  await ctx.repo.git(['-C', ctx.repo.seed, 'add', '-A']);
  await ctx.repo.git(['-C', ctx.repo.seed, 'commit', '-qm', 'add the image']);

  await writeFile(join(ctx.repo.seed, 'images/agent/Dockerfile'), 'FROM uncommitted\n');

  const sha = await ctx.repo.git(['-C', ctx.repo.seed, 'rev-parse', 'HEAD']);

  const imp = buildStubImp({ images: [] });
  const stub = buildStubRunner(buildRealProgramHandler(['git', 'tar'], ctx.repo.env), imp.handler);
  const printErr = mock<(text: string) => void>();

  const built = await runAgentImageBuild(
    { run: stub.run, printOut: () => {}, printErr },
    {
      image: 'agent-abc1234',
      sha,
      cwd: ctx.repo.seed,
      work: ctx.work,
      timeout: '45m',
      timeoutMs: 2_700_000,
    },
  );

  const check = await readFile(join(ctx.work, 'src/scripts/check-agent-image.ts'), 'utf8');
  const bunPin = await readFile(join(ctx.work, 'src/.bun-version'), 'utf8');
  const hasReadme = await Bun.file(join(ctx.work, 'src/README')).exists();

  expect(built).toStrictEqual({
    source: join(ctx.work, 'src'),
    digest: 'imp-build-stub-agent-abc1234',
  });

  expect(imp.builtDockerfiles).toStrictEqual(['FROM committed\n']);
  expect(check).toBe('check\n');
  expect(bunPin).toBe('1.4.9\n');
  expect(hasReadme).toBe(false);

  expect(printErr.mock.calls).toStrictEqual([
    [`building agent-abc1234 from ${sha}; impz images build shows no progress off a terminal\n`],
    ['{"name":"agent-abc1234"}\n'],
  ]);
});

test('it throws exit code 75, which the host’s timer retries, when the build outlives its timeout', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.repo.seed, 'images/agent'), { recursive: true });
  await mkdir(join(ctx.repo.seed, 'scripts'));
  await writeFile(join(ctx.repo.seed, 'images/agent/Dockerfile'), 'FROM committed\n');
  await writeFile(join(ctx.repo.seed, 'scripts/check-agent-image.ts'), 'check\n');
  await writeFile(join(ctx.repo.seed, '.bun-version'), '1.4.9\n');

  await ctx.repo.git(['-C', ctx.repo.seed, 'add', '-A']);
  await ctx.repo.git(['-C', ctx.repo.seed, 'commit', '-qm', 'add the image']);

  const sha = await ctx.repo.git(['-C', ctx.repo.seed, 'rev-parse', 'HEAD']);

  const imp = buildStubImp({ images: [], buildTimesOut: true });
  const stub = buildStubRunner(buildRealProgramHandler(['git', 'tar'], ctx.repo.env), imp.handler);

  const build = runAgentImageBuild(
    { run: stub.run, printOut: () => {}, printErr: () => {} },
    {
      image: 'agent-abc1234',
      sha,
      cwd: ctx.repo.seed,
      work: ctx.work,
      timeout: '45m',
      timeoutMs: 2_700_000,
    },
  );

  await expect(build).rejects.toStrictEqual(
    new ExitError(
      75,
      'impz images build did not finish within 45m; impd may still finish agent-abc1234, so read impz images list before a retry',
    ),
  );
});
