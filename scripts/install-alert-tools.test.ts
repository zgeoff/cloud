import { expect, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { installAlertTools } from './install-alert-tools.ts';
import type { StubHandler } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

async function setupTest() {
  const work = await mkdtemp(join(tmpdir(), 'install-alert-tools-'));

  onTestFinished(() => rm(work, { recursive: true, force: true }));

  const cache = join(work, 'cache');

  const encoder = new TextEncoder();

  const archive = encoder.encode('a release archive');
  const chart = encoder.encode('a chart archive');

  const pins = {
    tools: [
      {
        name: 'prometheus',
        version: '1.0.0',
        url: 'https://example.invalid/prometheus.tgz',
        sha256: new Bun.CryptoHasher('sha256').update(archive).digest('hex'),
        binaries: { promtool: 'prometheus-1.0.0/promtool' },
      },
    ],
    chart: 'oci://example.invalid/charts/stack',
    chartVersion: '2.0.0',
    chartSha256: new Bun.CryptoHasher('sha256').update(chart).digest('hex'),
  };

  const chartName = 'stack-2.0.0.tgz';

  // tar writes the member's file, and helm pull writes the chart archive
  const handler: StubHandler = async (call) => {
    if (call.argv[0] === 'tar') {
      await writeFile(join(call.argv[4] ?? '', basename(call.argv[6] ?? '')), '#!/bin/sh\n');

      return {};
    }

    if (call.argv[1] === 'pull') {
      const folder = call.argv[6] ?? '';

      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, chartName), chart);

      return {};
    }

    return { exitCode: 97, stderr: 'unexpected call' };
  };

  const downloads: string[] = [];
  const errors: string[] = [];

  return {
    cache,
    archive,
    chartName,
    chart,
    downloads,
    errors,
    run: async (served: Uint8Array | Error, toolsDir: string = cache) => {
      const stub = buildStubRunner(handler);

      const exitCode = await installAlertTools({
        env: { ALERT_TOOLS_DIR: toolsDir },
        run: stub.run,
        pins,
        download: (url) => {
          downloads.push(url);

          return served instanceof Error ? Promise.reject(served) : Promise.resolve(served);
        },
        printErr: (text) => {
          errors.push(text);
        },
      });

      return { exitCode, calls: stub.calls };
    },
  };
}

test('it downloads, checks and extracts a tool, links it, and pulls the chart', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(ctx.archive);
  const link = await readlink(join(ctx.cache, 'bin', 'promtool'));
  const charts = await readdir(join(ctx.cache, 'charts'));

  expect(result.exitCode).toBe(0);
  expect(ctx.errors).toStrictEqual([]);
  expect(ctx.downloads).toStrictEqual(['https://example.invalid/prometheus.tgz']);
  expect(link).toBe(join(ctx.cache, 'prometheus-1.0.0', 'promtool'));

  expect(result.calls.map((call) => call.argv[0] ?? '')).toStrictEqual([
    'tar',
    join(ctx.cache, 'bin', 'helm'),
  ]);

  expect(charts).toStrictEqual([ctx.chartName]);
});

test('it refuses a download that does not match its pinned checksum', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(new TextEncoder().encode('not a release'));
  const links = await readdir(join(ctx.cache, 'bin'));

  expect(result.exitCode).toBe(1);

  expect(ctx.errors).toStrictEqual([
    'install-alert-tools: https://example.invalid/prometheus.tgz does not match its pinned SHA-256\n',
  ]);

  expect(result.calls).toStrictEqual([]);
  expect(links).toStrictEqual([]);
});

test('it fails when a download fails', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(new Error('HTTP 404'));

  expect(result.exitCode).toBe(1);
  expect(ctx.errors).toHaveLength(1);
  expect(ctx.errors[0]).toContain('cannot download https://example.invalid/prometheus.tgz');
});

test('it links the tools and the chart a cache holds without a download', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.cache, 'prometheus-1.0.0'), { recursive: true });
  await writeFile(join(ctx.cache, 'prometheus-1.0.0', 'promtool'), '');
  await mkdir(join(ctx.cache, 'charts'), { recursive: true });
  await writeFile(join(ctx.cache, 'charts', ctx.chartName), ctx.chart);

  const result = await ctx.run(new Error('no download expected'));
  const link = await readlink(join(ctx.cache, 'bin', 'promtool'));

  expect(result.exitCode).toBe(0);
  expect(ctx.downloads).toStrictEqual([]);
  expect(result.calls).toStrictEqual([]);
  expect(link).toBe(join(ctx.cache, 'prometheus-1.0.0', 'promtool'));
});

test('it refuses a chart archive that does not match its pinned checksum', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.cache, 'prometheus-1.0.0'), { recursive: true });
  await mkdir(join(ctx.cache, 'charts'), { recursive: true });
  await writeFile(join(ctx.cache, 'charts', ctx.chartName), 'a moved release');

  const result = await ctx.run(new Error('no download expected'));
  const charts = await readdir(join(ctx.cache, 'charts'));

  expect(result.exitCode).toBe(1);
  expect(ctx.errors[0]).toContain('does not match its pinned SHA-256');
  expect(charts).toStrictEqual([]);
});

test('it links to absolute paths when the cache folder is relative', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(ctx.archive, relative(process.cwd(), ctx.cache));
  const link = await readlink(join(ctx.cache, 'bin', 'promtool'));

  expect(result.exitCode).toBe(0);
  expect(link).toBe(join(ctx.cache, 'prometheus-1.0.0', 'promtool'));
});
