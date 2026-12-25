import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createPreviewStore } from './create-preview-store.ts';
import { readListeningPorts } from './src/test-utils/read-listening-ports.ts';
import { startPreviewImpd } from './src/test-utils/start-preview-impd.ts';
import { stubApp } from './src/test-utils/stub-app.ts';
import { startPreviewService } from './start-preview-service.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'preview-service-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  return {
    directory,
    impd: startPreviewImpd(),
    stubPath: join(import.meta.dir, 'src', 'test-utils', 'run-stub-counting-proxy.ts'),
  };
}

test('it puts every imp impd lists under the public egress policy when it starts', async () => {
  const ctx = await setupTest();

  await ctx.impd.seedImp({ name: 'pv-0a1b2c3d-7', image: 'pv-base' });

  const service = startPreviewService({
    settings: {
      baseURL: 'http://cloudhost.test:8417',
      repos: new Set(['acme/greenhouse']),
      slots: 1,
      idleMs: 1_800_000,
      impDomain: 'imps.example.test',
      impImage: 'pv-base',
      impMemoryMib: 2048,
      impMaxMemoryMib: 2048,
      impGitHubSecret: null,
      impModelSecret: null,
      buildTimeoutMs: 600_000,
      healthTimeoutMs: 120_000,
      healthPollMs: 1000,
    },
    linkListener: { hostname: '127.0.0.1', port: 0 },
    webhookListener: { hostname: '127.0.0.1', port: 0 },
    impdURL: ctx.impd.url,
    databasePath: join(ctx.directory, 'previews.sqlite'),
    webhookSecret: 'whsec-example',
    githubApp: stubApp,
    impdToken: ctx.impd.token,
    sweepIntervalMs: 3_600_000,
    spend: null,
  });

  onTestFinished(() => service.stop());

  await waitFor(async () => {
    const modes = await ctx.impd.readEgressModes();

    expect(modes).toStrictEqual(new Map([['pv-0a1b2c3d-7', 'public']]));
  });
});

test('it waits for the idle sweep under way before its stop resolves', async () => {
  const ctx = await setupTest();

  await ctx.impd.seedImp({ name: 'pv-0a1b2c3d-7', image: 'pv-base' });

  const service = startPreviewService({
    settings: {
      baseURL: 'http://cloudhost.test:8417',
      repos: new Set(['acme/greenhouse']),
      slots: 1,
      idleMs: 1,
      impDomain: 'imps.example.test',
      impImage: 'pv-base',
      impMemoryMib: 2048,
      impMaxMemoryMib: 2048,
      impGitHubSecret: null,
      impModelSecret: null,
      buildTimeoutMs: 600_000,
      healthTimeoutMs: 120_000,
      healthPollMs: 1000,
    },
    linkListener: { hostname: '127.0.0.1', port: 0 },
    webhookListener: { hostname: '127.0.0.1', port: 0 },
    impdURL: ctx.impd.url,
    databasePath: join(ctx.directory, 'previews.sqlite'),
    webhookSecret: 'whsec-example',
    githubApp: stubApp,
    impdToken: ctx.impd.token,
    sweepIntervalMs: 20,
    spend: null,
  });

  onTestFinished(() => service.stop());

  const held = { sweep: false };

  await waitFor(async () => {
    const modes = await ctx.impd.readEgressModes();

    expect(modes.get('pv-0a1b2c3d-7')).toBe('public');
  });

  // a sweep's first sleep call freezes impd's connections, and the rule answers none of them
  ctx.impd.fail(
    'imps/sleep',
    { code: 'INTERNAL_SERVER_ERROR', status: 500 },
    {
      when: () => {
        if (!held.sweep) {
          held.sweep = true;

          ctx.impd.freeze();
        }

        return false;
      },
    },
  );

  await waitFor(() => {
    expect(held.sweep).toBeTrue();
  });

  const linkURL = `http://127.0.0.1:${String(service.linkPort)}/acme/greenhouse/7`;

  const linkResponse = await fetch(linkURL);
  const linkPage = await linkResponse.text();

  const stopping = service.stop();

  await waitFor(async () => {
    await expect(fetch(linkURL)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  const whileSweeping = Bun.peek.status(stopping);

  ctx.impd.thaw();

  await stopping;

  expect({ linkPage, whileSweeping }).toStrictEqual({
    linkPage: expect.stringContaining('acme/greenhouse#7 has no preview'),
    whileSweeping: 'pending',
  });
});

test('it keeps the model route listener closed until every imp has the public egress policy', async () => {
  const ctx = await setupTest();

  await ctx.impd.seedImp({ name: 'pv-0a1b2c3d-7', image: 'pv-base' });

  const held = { policy: false };

  // the first setPolicy call freezes impd's connections, and the rule answers none of them
  ctx.impd.fail(
    'imps/setPolicy',
    { code: 'INTERNAL_SERVER_ERROR', status: 500 },
    {
      when: () => {
        held.policy = true;

        ctx.impd.freeze();

        return false;
      },
    },
  );

  const service = startPreviewService({
    settings: {
      baseURL: 'http://cloudhost.test:8417',
      repos: new Set(['acme/greenhouse']),
      slots: 1,
      idleMs: 1_800_000,
      impDomain: 'imps.example.test',
      impImage: 'pv-base',
      impMemoryMib: 2048,
      impMaxMemoryMib: 2048,
      impGitHubSecret: null,
      impModelSecret: 'preview-model-counted',
      buildTimeoutMs: 600_000,
      healthTimeoutMs: 120_000,
      healthPollMs: 1000,
    },
    linkListener: { hostname: '127.0.0.1', port: 0 },
    webhookListener: { hostname: '127.0.0.1', port: 0 },
    impdURL: ctx.impd.url,
    databasePath: join(ctx.directory, 'previews.sqlite'),
    webhookSecret: 'whsec-example',
    githubApp: stubApp,
    impdToken: ctx.impd.token,
    sweepIntervalMs: 3_600_000,
    spend: {
      listener: { hostname: '127.0.0.1', port: 0 },
      settings: {
        proxyPath: ctx.stubPath,
        directory: join(ctx.directory, 'spend'),
        upstream: 'https://models.example.test',
        model: 'model-small',
        prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
        limitDollars: 2,
        idleMs: 1_800_000,
      },
    },
  });

  onTestFinished(() => service.stop());

  await waitFor(() => {
    expect(held.policy).toBeTrue();
  });

  // the kernel's table shows a bound socket even when the service has not reported its port
  const whileHeld = await readListeningPorts();

  ctx.impd.thaw();

  const spendPort = await waitFor(() => {
    const port = service.findSpendPort();

    if (port === null) {
      throw new Error('the model route listener has not opened');
    }

    return port;
  });

  const afterUpdate = await readListeningPorts();
  const modes = await ctx.impd.readEgressModes();

  expect({
    openedAfterUpdate: [...afterUpdate].filter((port) => !whileHeld.has(port)),
    modes,
  }).toStrictEqual({
    openedAfterUpdate: [spendPort],
    modes: new Map([['pv-0a1b2c3d-7', 'public']]),
  });
});

test("it sends a preview's model call from its route listener to that preview's proxy", async () => {
  const ctx = await setupTest();

  const seed = createPreviewStore(join(ctx.directory, 'previews.sqlite'));

  seed.upsertHead({
    repo: 'acme/greenhouse',
    number: 7,
    imp: 'pv-0a1b2c3d-7',
    headSHA: 'c0ffee1',
  });

  seed.close();

  const service = startPreviewService({
    settings: {
      baseURL: 'http://cloudhost.test:8417',
      repos: new Set(['acme/greenhouse']),
      slots: 1,
      idleMs: 1_800_000,
      impDomain: 'imps.example.test',
      impImage: 'pv-base',
      impMemoryMib: 2048,
      impMaxMemoryMib: 2048,
      impGitHubSecret: null,
      impModelSecret: 'preview-model-counted',
      buildTimeoutMs: 600_000,
      healthTimeoutMs: 120_000,
      healthPollMs: 1000,
    },
    linkListener: { hostname: '127.0.0.1', port: 0 },
    webhookListener: { hostname: '127.0.0.1', port: 0 },
    impdURL: ctx.impd.url,
    databasePath: join(ctx.directory, 'previews.sqlite'),
    webhookSecret: 'whsec-example',
    githubApp: stubApp,
    impdToken: ctx.impd.token,
    sweepIntervalMs: 3_600_000,
    spend: {
      listener: { hostname: '127.0.0.1', port: 0 },
      settings: {
        proxyPath: ctx.stubPath,
        directory: join(ctx.directory, 'spend'),
        upstream: 'https://models.example.test',
        model: 'model-small',
        prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
        limitDollars: 2,
        idleMs: 1_800_000,
      },
    },
  });

  onTestFinished(() => service.stop());

  const spendPort = await waitFor(() => {
    const port = service.findSpendPort();

    if (port === null) {
      throw new Error('the model route listener has not opened');
    }

    return port;
  });

  const response = await fetch(`http://127.0.0.1:${String(spendPort)}/pv-0a1b2c3d-7/v1/messages`, {
    method: 'POST',
    body: '{"model":"model-small"}',
  });

  const body: unknown = await response.json();

  expect(body).toStrictEqual({
    method: 'POST',
    path: '/pv-0a1b2c3d-7/v1/messages',
    body: '{"model":"model-small"}',
    routes: ['pv-0a1b2c3d-7'],
    limit: 2,
  });
});
