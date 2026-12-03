import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { $ } from 'bun';
import { z } from 'zod';
import { stackImages } from './scripts/deploy/constants.ts';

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
    permissions: z.record(z.string(), z.string()).optional(),
  });

  const workflowSchema = z.object({ jobs: z.record(z.string(), jobSchema) });
  const packageSchema = z.object({ scripts: z.record(z.string(), z.string()) });
  const root = import.meta.dir;
  const read = (path: string) => Bun.YAML.parse(readFileSync(join(root, path), 'utf8'));
  const ci = ciSchema.parse(read('.github/ci.yml'));
  const mainWorkflow = read('.github/workflows/main.yml');
  const main = workflowSchema.parse(mainWorkflow);

  // each job of main.yml as the YAML holds it, for the keys that the checks above do not name
  const jobs = z.object({ jobs: z.record(z.string(), z.unknown()) }).parse(mainWorkflow).jobs;
  const pr = workflowSchema.parse(read('.github/workflows/pr.yml'));
  const pkgText = readFileSync(join(root, 'package.json'), 'utf8');
  const pkg = packageSchema.parse(JSON.parse(pkgText));

  const listing = await $`git ls-files --cached --others --exclude-standard`.cwd(root).text();

  const slowTests = Object.keys(ci['slow-tests']);

  // the jobs that gate the run and the jobs that follow the tests; every other job of main.yml is a
  // slow test, so a job added to the file joins that list with no edit here
  const gateJobs = ['pick-tests', 'checks'];
  const releaseJobs = ['deploy', 'deploy-check'];

  const gatedJobs = Object.keys(main.jobs).filter(
    (name) => !gateJobs.includes(name) && !releaseJobs.includes(name),
  );

  return {
    ci,
    main,
    jobs,
    pr,
    pkg,
    slowTests,
    gatedJobs,
    releaseJobs,
    files: listing.split('\n').filter(Boolean),

    // every job of main.yml that the deploy job waits for; the pin job opens a pull request, and
    // the cache job removes old caches, and neither tests nor ships anything
    testJobs: [...gateJobs, ...gatedJobs].filter(
      (name) => !['pin-atc-gateway-images', 'remove-stale-store-caches'].includes(name),
    ),

    // true when the push test is a whole term of the condition's `&&` chain, and no `||` joins the
    // chain's terms
    isPushOnly: (condition: unknown) => {
      const expression = String(condition ?? '')
        .replace(/^\s*\$\{\{/u, '')
        .replace(/\}\}\s*$/u, '');

      const terms: string[] = [];
      let depth = 0;
      let start = 0;

      for (let index = 0; index < expression.length; index += 1) {
        const pair = expression.slice(index, index + 2);
        const char = expression.charAt(index);

        if (char === "'") {
          // skip to the quote that closes the string; a doubled quote is a quote inside it
          index += 1;

          while (
            index < expression.length &&
            (expression.charAt(index) !== "'" || expression.charAt(index + 1) === "'")
          ) {
            index += expression.charAt(index) === "'" ? 2 : 1;
          }
        } else if (char === '(') {
          depth += 1;
        } else if (char === ')') {
          depth -= 1;
        } else if (depth === 0 && pair === '||') {
          return false;
        } else if (depth === 0 && pair === '&&') {
          terms.push(expression.slice(start, index).trim());

          start = index + 2;
        }
      }

      terms.push(expression.slice(start).trim());

      return terms.includes("github.event_name == 'push'");
    },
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
  expect(ctx.isPushOnly(deploy?.if)).toBe(true);

  expect(
    ctx.isPushOnly("github.event_name == 'push' || github.event_name == 'workflow_dispatch'"),
  ).toBe(false);

  expect(ctx.isPushOnly("(github.event_name == 'push' || true) && !cancelled()")).toBe(false);

  expect(
    ctx.isPushOnly(
      "github.event_name == 'push' && github.event_name != '(' || github.event_name == 'workflow_dispatch'",
    ),
  ).toBe(false);

  expect(String(deploy?.if)).toContain("!contains(needs.*.result, 'failure')");
  expect(String(deploy?.if)).toContain("!contains(needs.*.result, 'cancelled')");
  expect(deploy?.needs).toStrictEqual(expect.arrayContaining(ctx.testJobs));
});

test('it keeps the check job, which reads a production credential for its alert, in the release environment', async () => {
  const ctx = await setupTest();

  expect(ctx.main.jobs['deploy-check']?.environment).toBe('release');
  expect(ctx.isPushOnly(ctx.main.jobs['deploy-check']?.if)).toBe(true);
});

test('it keeps the pin job, which opens a pull request, on a push', async () => {
  const ctx = await setupTest();

  expect(ctx.isPushOnly(ctx.main.jobs['pin-atc-gateway-images']?.if)).toBe(true);
});

test('it counts a main.yml job with no pick-tests condition as a slow test', async () => {
  const ctx = await setupTest();

  expect(ctx.gatedJobs).toContain('nixos-checks');
  expect(ctx.gatedJobs).not.toContain('deploy');
  expect(ctx.gatedJobs).not.toContain('pick-tests');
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

test('it keeps a slow test that waits for a skipped job from skipping with it', async () => {
  const ctx = await setupTest();

  // a dispatch that names one test skips nix-lint, and a job that waits for it must still run
  const waiting = ctx.gatedJobs.filter((name) =>
    [ctx.main.jobs[name]?.needs].flat().includes('nix-lint'),
  );

  expect(waiting).not.toStrictEqual([]);

  for (const name of waiting) {
    const condition = String(ctx.main.jobs[name]?.if);

    expect(condition).toContain('!cancelled()');
    expect(condition).toContain("!contains(needs.*.result, 'failure')");
    expect(condition).toContain("!contains(needs.*.result, 'cancelled')");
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

test('it runs the gateway fixture on a change to each repo file that its image builder reads', async () => {
  const ctx = await setupTest();

  const builder = readFileSync(
    join(import.meta.dir, 'scripts/src/test-utils/shell/with-fixture-images.sh'),
    'utf8',
  );

  const read = [...builder.matchAll(/\$repo\/(?<path>[\w./-]+)/gu)]
    .map((match) => match.groups?.['path'] ?? '')
    .filter((path) => ctx.files.includes(path));

  const entry = ctx.ci['slow-tests']['test-atc-gateway-fixture'];
  const globs = typeof entry === 'object' ? entry['run-when-changed'] : [];
  const uncovered = read.filter((path) => !globs.some((glob) => new Bun.Glob(glob).match(path)));

  expect(read).toContain('packages/topology/constants.json');
  expect(uncovered).toStrictEqual([]);
});

test('it gives a write permission only to a job that runs on a push', async () => {
  const ctx = await setupTest();

  const writers = Object.entries(ctx.main.jobs).filter(([, job]) =>
    Object.values(job.permissions ?? {}).includes('write'),
  );

  expect(writers.map(([name]) => name).toSorted()).toStrictEqual([
    'deploy',
    'remove-stale-store-caches',
    'store-images',
  ]);

  expect(writers.filter(([, job]) => !ctx.isPushOnly(job.if))).toStrictEqual([]);

  // a dispatch of another branch cannot enter the release environment, which admits main alone
  expect(writers.filter(([, job]) => job.environment !== 'release')).toStrictEqual([]);
});

test('it gives the store job alone the token that writes packages, and no job a registry token before it', async () => {
  const ctx = await setupTest();

  const holders = Object.entries(ctx.main.jobs)
    .filter(([, job]) => job.permissions?.['packages'] === 'write')
    .map(([name]) => name);

  expect(holders).toStrictEqual(['store-images']);
  expect(ctx.isPushOnly(ctx.main.jobs['store-images']?.if)).toBe(true);
});

test('it restores the alert tools cache before the offline alert checks and saves it on a push only', () => {
  const workflow = readFileSync(join(import.meta.dir, '.github/workflows/nix-lint.yml'), 'utf8');

  const stepSchema = z.object({
    name: z.string(),
    uses: z.string().optional(),
    run: z.string().optional(),
    if: z.string().optional(),
  });

  const nixLintSchema = z.object({ steps: z.array(stepSchema) });
  const workflowSchema = z.object({ jobs: z.object({ 'nix-lint': nixLintSchema }) });
  const steps = workflowSchema.parse(Bun.YAML.parse(workflow)).jobs['nix-lint'].steps;
  const position = (name: string) => steps.findIndex((step) => step.name === name);
  const save = steps[position('Save the alert tools')];
  const restoreAt = position('Restore the alert tools');
  const checkAt = position('Alert rules and charts');

  expect(steps[restoreAt]?.uses).toStartWith('actions/cache/restore@');
  expect(steps[checkAt]?.run).toBe('bun run check:alerts');
  expect(restoreAt).toBeLessThan(checkAt);
  expect(checkAt).toBeLessThan(position('Save the alert tools'));
  expect(save?.uses).toStartWith('actions/cache/save@');
  expect(save?.if).toContain("github.event_name == 'push'");
});

test('it runs the offline alert checks outside the shared checks job, which cannot restore a cache', async () => {
  const ctx = await setupTest();

  expect(ctx.ci.scripts).not.toContain('check:alerts');
});

test('it reads a secret of the repo in a job of the release environment only', async () => {
  const ctx = await setupTest();

  const readers = Object.entries(ctx.jobs).filter(([, job]) =>
    /secrets\.(?!GITHUB_TOKEN)\w+/u.test(JSON.stringify(job)),
  );

  expect(readers.map(([name]) => name).toSorted()).toStrictEqual([
    'deploy',
    'deploy-check',
    'pin-atc-gateway-images',
  ]);

  const outside = readers.filter(([name]) => ctx.main.jobs[name]?.environment !== 'release');

  expect(outside).toStrictEqual([]);
});

test('it makes the store job wait for every image test, and the pin job wait for the store job', async () => {
  const ctx = await setupTest();

  expect(ctx.main.jobs['store-images']?.needs).toStrictEqual(
    expect.arrayContaining(['test-agent-image', 'test-atc-gateway-fixture', 'images']),
  );

  expect(ctx.main.jobs['pin-atc-gateway-images']?.needs).toStrictEqual(
    expect.arrayContaining(['store-images']),
  );
});

test.each(stackImages.map((image) => [image.name, image.env] as const))(
  'it gives deploy the %s image that the store job outputs, as %s, in its plan, pin and record steps',
  async (name, env) => {
    const ctx = await setupTest();

    const storeOutputs = z
      .object({ outputs: z.record(z.string(), z.string()) })
      .parse(ctx.jobs['store-images']).outputs;

    const deployText = JSON.stringify(ctx.jobs['deploy']);
    const passed = `${env}":"\${{ needs.store-images.outputs.${name}-image }}`;

    expect(ctx.main.jobs['deploy']?.needs).toStrictEqual(expect.arrayContaining(['store-images']));
    expect(Object.keys(storeOutputs)).toContain(`${name}-image`);
    expect(deployText.split(passed)).toHaveLength(4);
  },
);
