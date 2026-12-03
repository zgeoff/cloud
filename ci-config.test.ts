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
    pr,
    pkg,
    slowTests,
    gatedJobs,
    releaseJobs,
    files: listing.split('\n').filter(Boolean),

    // every job of main.yml that the deploy job waits for; the pin job opens a pull request after
    // the images and ships nothing
    testJobs: [...gateJobs, ...gatedJobs].filter((name) => name !== 'pin-atc-gateway-images'),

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
