import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { $ } from 'bun';
import { z } from 'zod';

async function setupTest() {
  const names = z.array(z.string());

  const slowTestSchema = z.union([
    z.enum(['always', 'daily']),
    z.object({ 'run-when-changed': names }),
  ]);

  const ciSchema = z.object({ scripts: names, 'slow-tests': z.record(z.string(), slowTestSchema) });

  const jobSchema = z.object({
    if: z.union([z.string(), z.boolean()]).optional(),
    needs: z.union([z.string(), names]).optional(),
    environment: z.string().optional(),
  });

  const workflowSchema = z.object({ jobs: z.record(z.string(), jobSchema) });
  const packageSchema = z.object({ scripts: z.record(z.string(), z.string()) });
  const root = import.meta.dir;
  const read = (path: string) => Bun.YAML.parse(readFileSync(join(root, path), 'utf8'));
  const ci = ciSchema.parse(read('.github/ci.yml'));
  const main = workflowSchema.parse(read('.github/workflows/main.yml'));
  const pr = workflowSchema.parse(read('.github/workflows/pr.yml'));
  const pkgText = readFileSync(join(root, 'package.json'), 'utf8');
  const pkg = packageSchema.parse(JSON.parse(pkgText));

  const listing = await $`git ls-files --cached --others --exclude-standard`.cwd(root).text();

  const slowTests = Object.keys(ci['slow-tests']);

  // the jobs of main.yml that gate on pick-tests are its slow tests
  const gatedJobs = Object.entries(main.jobs)
    .filter(([, job]) => String(job.if ?? '').includes('pick-tests.outputs.runs'))
    .map(([name]) => name);

  return {
    ci,
    main,
    pr,
    pkg,
    slowTests,
    gatedJobs,
    files: listing.split('\n').filter(Boolean),

    // the pin job runs after the images and never gates the deploy
    testJobs: [
      'pick-tests',
      'checks',
      ...slowTests.filter((name) => name !== 'pin-atc-gateway-images'),
    ],
  };
}

test('it names only package scripts in ci.yml', async () => {
  const ctx = await setupTest();

  const missing = ctx.ci.scripts.filter((name) => !(name in ctx.pkg.scripts));

  expect(missing).toStrictEqual([]);
});

test('it keeps pr.yml to the checks, nix-lint and pr jobs, with pr needing the other two', async () => {
  const ctx = await setupTest();

  expect(Object.keys(ctx.pr.jobs).toSorted()).toStrictEqual(['checks', 'nix-lint', 'pr']);
  expect(ctx.pr.jobs['pr']?.needs).toStrictEqual(['checks', 'nix-lint']);
  expect(ctx.pr.jobs['pr']?.if).toBe('always()');
});

test('it gives deploy the release environment, the push-only condition and every test job', async () => {
  const ctx = await setupTest();

  const deploy = ctx.main.jobs['deploy'];

  expect(deploy?.environment).toBe('release');
  expect(String(deploy?.if)).toContain("github.event_name == 'push'");
  expect(String(deploy?.if)).toContain("!contains(needs.*.result, 'failure')");
  expect(String(deploy?.if)).toContain("!contains(needs.*.result, 'cancelled')");
  expect(deploy?.needs).toStrictEqual(expect.arrayContaining(ctx.testJobs));
});

test('it keeps the check job, which reads a production credential for its alert, in the release environment', async () => {
  const ctx = await setupTest();

  expect(ctx.main.jobs['deploy-check']?.environment).toBe('release');
  expect(String(ctx.main.jobs['deploy-check']?.if)).toContain("github.event_name == 'push'");
});

test('it gives each slow test in main.yml an entry in ci.yml, and each entry a job', async () => {
  const ctx = await setupTest();

  expect(ctx.gatedJobs.toSorted()).toStrictEqual(ctx.slowTests.toSorted());
});

test('it gates each slow test on its own entry in pick-tests', async () => {
  const ctx = await setupTest();

  for (const name of ctx.gatedJobs) {
    expect(String(ctx.main.jobs[name]?.if)).toContain(`['${name}']`);
  }
});

test('it lists only paths that match a file of the checkout', async () => {
  const ctx = await setupTest();

  const paths = Object.entries(ctx.ci['slow-tests']).flatMap(([name, entry]) =>
    typeof entry === 'string' ? [] : entry['run-when-changed'].map((path) => `${name}: ${path}`),
  );

  const unmatched = paths.filter((entry) => {
    const glob = new Bun.Glob(entry.slice(entry.indexOf(': ') + 2));

    return !ctx.files.some((file) => glob.match(file));
  });

  expect(unmatched).toStrictEqual([]);
});
