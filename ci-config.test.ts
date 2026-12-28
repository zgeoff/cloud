import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { $ } from 'bun';
import { z } from 'zod';
import { cloudImagesRecord } from './scripts/release/cloud-images-record.ts';
import { releaseRegistry } from './scripts/release/release-registry.ts';

async function setupTest() {
  const names = z.array(z.string());

  const slowTestSchema = z.union([
    z.enum(['always', 'always-except-image-pins', 'daily']),
    z.object({ 'run-when-changed': names }),
  ]);

  const ciSchema = z.object({
    'image-pins': z.record(z.string(), names),
    'slow-tests': z.record(z.string(), slowTestSchema),
  });

  const jobsSchema = z.object({ jobs: z.record(z.string(), z.unknown()) });
  const root = import.meta.dir;
  const ciText = readFileSync(join(root, '.github/ci.yml'), 'utf8');
  const mainText = readFileSync(join(root, '.github/workflows/main.yml'), 'utf8');
  const ci = ciSchema.parse(Bun.YAML.parse(ciText));
  const main = jobsSchema.parse(Bun.YAML.parse(mainText));

  const listing = await $`git ls-files -z --cached --others --exclude-standard`.cwd(root).text();

  return {
    ci,
    jobs: main.jobs,
    root,
    files: listing.split('\0').filter(Boolean),
  };
}

test('it gives each job that pick-tests gates an entry in ci.yml, and each entry a job', async () => {
  const ctx = await setupTest();

  // a job that reads a key that ci.yml lacks reads null, and the run skips it without a word
  const gated = Object.values(ctx.jobs).flatMap((job) => {
    const condition = z.object({ if: z.string() }).safeParse(job);
    const key = /outputs\.runs\)\['(?<key>[\w-]+)'\]/u.exec(condition.data?.if ?? '');
    const name = z.object({ key: z.string() }).safeParse(key?.groups).data?.key;

    return name === undefined ? [] : [name];
  });

  expect(gated.toSorted()).toStrictEqual(Object.keys(ctx.ci['slow-tests']).toSorted());
});

test('it installs the Pulumi CLI in no workflow through pulumi/actions, which needs a version list from raw.githubusercontent.com', async () => {
  const ctx = await setupTest();

  const usesSchema = z.object({ uses: z.string().optional() });
  const stepsSchema = z.object({ steps: z.array(usesSchema).optional() });
  const workflowSchema = z.object({ jobs: z.record(z.string(), usesSchema.and(stepsSchema)) });

  const used = ctx.files
    .filter((file) => /^\.github\/workflows\/[^/]+\.ya?ml$/u.test(file))
    .flatMap((file) => {
      const text = readFileSync(join(ctx.root, file), 'utf8');
      const workflow = workflowSchema.parse(Bun.YAML.parse(text));
      const jobs = Object.values(workflow.jobs);
      const steps = [...jobs, ...jobs.flatMap((job) => job.steps ?? [])];

      // GitHub resolves an action's owner and name in any case
      return steps.map((step) => `${file}: ${(step.uses ?? '').toLowerCase()}`);
    });

  expect({
    pulumiActions: used.filter((entry) => entry.includes(': pulumi/actions@')),
    readsCheckout: used.some((entry) => entry.includes(': actions/checkout@')),
  }).toStrictEqual({ pulumiActions: [], readsCheckout: true });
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
    join(ctx.root, 'scripts/src/test-utils/shell/with-fixture-images.sh'),
    'utf8',
  );

  const read = [...builder.matchAll(/\$repo\/(?<path>[\w./-]+)/gu)]
    .map((match) => z.object({ path: z.string() }).safeParse(match.groups).data?.path ?? '')
    .filter((path) => ctx.files.includes(path));

  const entry = ctx.ci['slow-tests']['test-atc-gateway-fixture'];
  const globs = typeof entry === 'object' ? entry['run-when-changed'] : [];
  const uncovered = read.filter((path) => !globs.some((glob) => new Bun.Glob(glob).match(path)));

  expect(read).toContain('packages/topology/constants.json');
  expect(uncovered).toStrictEqual([]);
});

test('it lists as pins of the stack file only the images that this repo builds, and those of nixie', async () => {
  const ctx = await setupTest();

  const nixieRecord = releaseRegistry.find((record) => record.name === 'nixie');

  const pinned = [...cloudImagesRecord.pins, ...(nixieRecord?.pins ?? [])].flatMap((pin) =>
    pin.lines.map((line) => line.pattern),
  );

  expect(pinned).toIncludeAllMembers(ctx.ci['image-pins']['infra/Pulumi.prod.yaml'] ?? []);
});

test('it matches each image pin once in its file', async () => {
  const ctx = await setupTest();

  const counts = Object.entries(ctx.ci['image-pins']).flatMap(([file, patterns]) => {
    const text = readFileSync(join(ctx.root, file), 'utf8');

    return patterns.map((pattern) => [...text.matchAll(new RegExp(pattern, 'gmu'))].length);
  });

  expect(counts).toSatisfyAll((count) => count === 1);
});

test('it runs the jobs that build, store and pin the images under one rule', async () => {
  const ctx = await setupTest();

  const jobs = ['test-agent-image', 'images', 'store-images', 'pin-atc-gateway-images'];

  // a store job that runs without the build jobs finds no image to push, and fails the run
  expect(jobs.map((job) => ctx.ci['slow-tests'][job])).toStrictEqual(
    jobs.map(() => 'always-except-image-pins'),
  );
});
