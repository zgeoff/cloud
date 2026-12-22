import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackgroundWork } from '@zgeoff/std';
import { createFakeClock } from '@zgeoff/testing/clock';
import { buildSpendProxyIO } from './build-spend-proxy-io.ts';
import { createSpendProxies } from './create-spend-proxies.ts';
import { readProcessStatus } from './src/test-utils/read-process-status.ts';
import { waitForCondition } from './src/test-utils/wait-for-condition.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'spend-proxies-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  const clock = createFakeClock({ startMs: Date.parse('2026-10-15T09:00:00Z') });
  const lines: string[] = [];

  return {
    directory,
    clock,
    lines,
    stubPath: join(import.meta.dir, 'src', 'test-utils', 'run-stub-counting-proxy.ts'),
    deps: {
      now: clock.now,
      log: (line: string) => {
        lines.push(line);
      },
      io: buildSpendProxyIO(),
      background: createBackgroundWork({
        onError: (error, label) => {
          lines.push(`${label} failed: ${String(error)}`);
        },
      }),
    },
  };
}

test('it starts a proxy for an imp with the imp as its one route and the limit and prices it was given', async () => {
  const ctx = await setupTest();

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    ctx.deps,
  );

  onTestFinished(() => proxies.removeAll());

  const hold = await proxies.holdProxy('pv-0a1b2c3d-7');

  const origin = hold.origin;

  const response = await fetch(`${origin}/pv-0a1b2c3d-7/v1/messages`, { method: 'POST' });
  const echo: unknown = await response.json();
  const config: unknown = await Bun.file(join(ctx.directory, 'spend', 'pv-0a1b2c3d-7.json')).json();

  expect(echo).toMatchObject({ path: '/pv-0a1b2c3d-7/v1/messages', routes: ['pv-0a1b2c3d-7'] });

  expect(config).toStrictEqual({
    listen: { hostname: '127.0.0.1', port: 0 },
    store: join(ctx.directory, 'spend', 'pv-0a1b2c3d-7.count.json'),
    limits: { dollars: 2 },
    routes: {
      'pv-0a1b2c3d-7': {
        upstream: 'https://models.example.test',
        model: 'model-small',
        prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      },
    },
  });
});

test('it starts one proxy for two calls at once', async () => {
  const ctx = await setupTest();

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    ctx.deps,
  );

  onTestFinished(() => proxies.removeAll());

  const [first, second] = await Promise.all([
    proxies.holdProxy('pv-0a1b2c3d-7'),
    proxies.holdProxy('pv-0a1b2c3d-7'),
  ]);

  expect(second.origin).toBe(first.origin);
});

test('it starts a proxy again after the one it started exits', async () => {
  const ctx = await setupTest();

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    ctx.deps,
  );

  onTestFinished(() => proxies.removeAll());

  const first = await proxies.holdProxy('pv-0a1b2c3d-7');

  await fetch(`${first.origin}/exit`);
  await waitForCondition(() => ctx.lines.includes('pv-0a1b2c3d-7: the counting proxy exited 0'));

  const second = await proxies.holdProxy('pv-0a1b2c3d-7');
  const response = await fetch(`${second.origin}/pv-0a1b2c3d-7/v1/models`);

  expect(response.status).toBe(200);
});

test('it starts one proxy again for two calls that arrive together after it exits', async () => {
  const ctx = await setupTest();

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    ctx.deps,
  );

  onTestFinished(() => proxies.removeAll());

  const exited = await proxies.holdProxy('pv-0a1b2c3d-7');

  await fetch(`${exited.origin}/exit`);
  await waitForCondition(() => ctx.lines.includes('pv-0a1b2c3d-7: the counting proxy exited 0'));

  const [first, second] = await Promise.all([
    proxies.holdProxy('pv-0a1b2c3d-7'),
    proxies.holdProxy('pv-0a1b2c3d-7'),
  ]);

  expect(second.origin).toBe(first.origin);
});

test('it logs each later line of a proxy under the imp name', async () => {
  const ctx = await setupTest();

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    ctx.deps,
  );

  onTestFinished(() => proxies.removeAll());

  const hold = await proxies.holdProxy('pv-0a1b2c3d-7');

  const origin = hold.origin;

  await fetch(`${origin}/pv-0a1b2c3d-7/v1/models`);

  const logged = waitForCondition(() =>
    ctx.lines.includes('pv-0a1b2c3d-7: {"event":"request","path":"/pv-0a1b2c3d-7/v1/models"}'),
  );

  await expect(logged).resolves.toBeUndefined();
});

test('it fails a call whose proxy never prints its start line', async () => {
  const ctx = await setupTest();

  const proxies = createSpendProxies(
    {
      proxyPath: '/bin/false',
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    ctx.deps,
  );

  await expect(proxies.holdProxy('pv-0a1b2c3d-7')).rejects.toThrow(
    'the counting proxy for pv-0a1b2c3d-7 did not start',
  );
});

test('it logs the proxy start line under the imp name', async () => {
  const ctx = await setupTest();

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    ctx.deps,
  );

  onTestFinished(() => proxies.removeAll());

  await proxies.holdProxy('pv-0a1b2c3d-7');

  expect(ctx.lines).toContainEqual(expect.toStartWith('pv-0a1b2c3d-7: {"event":"proxy.started"'));
});

test('it logs what a proxy prints before it exits without starting', async () => {
  const ctx = await setupTest();

  // echo prints the arguments it was given and exits, as a proxy that fails at start would print
  // its error
  const proxies = createSpendProxies(
    {
      proxyPath: '/bin/echo',
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    ctx.deps,
  );

  await Promise.allSettled([proxies.holdProxy('pv-0a1b2c3d-7')]);

  expect(ctx.lines).toContain(
    `pv-0a1b2c3d-7: --config ${join(ctx.directory, 'spend', 'pv-0a1b2c3d-7.json')}`,
  );
});

test('it removes a closed preview proxy with its config and its count', async () => {
  const ctx = await setupTest();

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    ctx.deps,
  );

  onTestFinished(() => proxies.removeAll());

  const hold = await proxies.holdProxy('pv-0a1b2c3d-7');

  const origin = hold.origin;

  await writeFile(
    join(ctx.directory, 'spend', 'pv-0a1b2c3d-7.count.json'),
    '{"dollars":1,"tokens":9}',
  );

  await proxies.removeProxy('pv-0a1b2c3d-7');

  const answer = await fetch(`${origin}/pv-0a1b2c3d-7/v1/models`).catch(() => null);
  const files = await readdir(join(ctx.directory, 'spend'));

  expect(answer).toBeNull();
  expect(files).toStrictEqual([]);
});

test('it stops a proxy unused for the idle time and keeps its count', async () => {
  const ctx = await setupTest();

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    ctx.deps,
  );

  onTestFinished(() => proxies.removeAll());

  const idle = await proxies.holdProxy('pv-0a1b2c3d-7');

  idle.release();
  ctx.clock.advance(1_200_000);

  const used = await proxies.holdProxy('pv-0a1b2c3d-8');

  used.release();

  await writeFile(
    join(ctx.directory, 'spend', 'pv-0a1b2c3d-7.count.json'),
    '{"dollars":1,"tokens":9}',
  );

  ctx.clock.advance(1_200_000);

  await proxies.removeIdle();

  const idleAnswer = await fetch(`${idle.origin}/pv-0a1b2c3d-7/v1/models`).catch(() => null);
  const usedAnswer = await fetch(`${used.origin}/pv-0a1b2c3d-8/v1/models`);
  const files = await readdir(join(ctx.directory, 'spend'));

  expect(idleAnswer).toBeNull();
  expect(usedAnswer.status).toBe(200);
  expect(files).toContain('pv-0a1b2c3d-7.count.json');
});

test('it keeps a proxy that holds a call past the idle time', async () => {
  const ctx = await setupTest();

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    ctx.deps,
  );

  onTestFinished(() => proxies.removeAll());

  const streaming = await proxies.holdProxy('pv-0a1b2c3d-7');

  ctx.clock.advance(2_400_000);

  await proxies.removeIdle();

  const answer = await fetch(`${streaming.origin}/pv-0a1b2c3d-7/v1/models`);

  expect(answer.status).toBe(200);
});

test('it keeps a proxy that a call asked for before an idle sweep, while its start is still under way', async () => {
  const ctx = await setupTest();

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    ctx.deps,
  );

  onTestFinished(() => proxies.removeAll());

  const holding = proxies.holdProxy('pv-0a1b2c3d-7');

  ctx.clock.advance(2_400_000);

  await proxies.removeIdle();

  const hold = await holding;
  const answer = await fetch(`${hold.origin}/pv-0a1b2c3d-7/v1/models`);

  expect(answer.status).toBe(200);
});

test('it starts the proxy for a call that arrives during an idle stop only after the old one exits', async () => {
  const ctx = await setupTest();

  const io = buildSpendProxyIO();
  const started: ReturnType<typeof io.runProxy>[] = [];

  // records, as each start writes its config, how the proxy started before it ended: its exit
  // code, or the signal that stopped it, or null while it still runs
  const endedBefore: (number | string | null | undefined)[] = [];

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    {
      ...ctx.deps,
      io: {
        ...io,
        writeFile: (path, text) => {
          endedBefore.push(started.at(-1)?.exitCode ?? started.at(-1)?.signalCode);

          return io.writeFile(path, text);
        },
        runProxy: (argv) => {
          const child = io.runProxy(argv);

          started.push(child);

          return child;
        },
      },
    },
  );

  // a stopped proxy cannot exit on the removal's SIGTERM, so the cleanup continues it first
  onTestFinished(async () => {
    started[0]?.kill('SIGCONT');

    await proxies.removeAll();
  });

  const first = await proxies.holdProxy('pv-0a1b2c3d-7');

  first.release();
  ctx.clock.advance(2_400_000);

  // a stopped process holds its SIGTERM until it continues, so the old proxy stays up while the
  // second call asks for one
  const oldPID = started[0]?.pid ?? 0;

  process.kill(oldPID, 'SIGSTOP');

  await waitForCondition(() => readProcessStatus(oldPID).stopped);

  const sweeping = proxies.removeIdle();

  await waitForCondition(() => readProcessStatus(oldPID).pendingSignals.includes('SIGTERM'));

  const holding = proxies.holdProxy('pv-0a1b2c3d-7');

  process.kill(oldPID, 'SIGCONT');

  await sweeping;

  const second = await holding;
  const answer = await fetch(`${second.origin}/pv-0a1b2c3d-7/v1/models`);

  expect(endedBefore).toStrictEqual([undefined, expect.toBeOneOf([0, 'SIGTERM'])]);
  expect(answer.status).toBe(200);
});

test('it removes the files of a proxy whose idle stop is under way only after it exits', async () => {
  const ctx = await setupTest();

  const io = buildSpendProxyIO();
  const started: ReturnType<typeof io.runProxy>[] = [];

  // records, as each file goes, how the proxy ended: its exit code, or the signal that stopped
  // it, or null while it still runs
  const endedBefore: (number | string | null | undefined)[] = [];

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    {
      ...ctx.deps,
      io: {
        ...io,
        removeFile: (path) => {
          endedBefore.push(started[0]?.exitCode ?? started[0]?.signalCode);

          return io.removeFile(path);
        },
        runProxy: (argv) => {
          const child = io.runProxy(argv);

          started.push(child);

          return child;
        },
      },
    },
  );

  // a stopped proxy cannot exit on the removal's SIGTERM, so the cleanup continues it first
  onTestFinished(async () => {
    started[0]?.kill('SIGCONT');

    await proxies.removeAll();
  });

  const first = await proxies.holdProxy('pv-0a1b2c3d-7');

  first.release();
  ctx.clock.advance(2_400_000);

  // a stopped process holds its SIGTERM until it continues, so the idle stop stays under way
  // while the preview closes
  const oldPID = started[0]?.pid ?? 0;

  process.kill(oldPID, 'SIGSTOP');

  await waitForCondition(() => readProcessStatus(oldPID).stopped);

  const sweeping = proxies.removeIdle();

  await waitForCondition(() => readProcessStatus(oldPID).pendingSignals.includes('SIGTERM'));

  const removing = proxies.removeProxy('pv-0a1b2c3d-7');

  process.kill(oldPID, 'SIGCONT');

  await Promise.all([sweeping, removing]);

  expect(endedBefore).toStrictEqual([
    expect.toBeOneOf([0, 'SIGTERM']),
    expect.toBeOneOf([0, 'SIGTERM']),
    expect.toBeOneOf([0, 'SIGTERM']),
  ]);
});

test('it refuses a call that waits on an exited proxy when the preview closes, and leaves no proxy running', async () => {
  const ctx = await setupTest();

  const io = buildSpendProxyIO();
  const started: ReturnType<typeof io.runProxy>[] = [];

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    {
      ...ctx.deps,
      io: {
        ...io,
        runProxy: (argv) => {
          const child = io.runProxy(argv);

          started.push(child);

          return child;
        },
      },
    },
  );

  onTestFinished(() => proxies.removeAll());

  const exited = await proxies.holdProxy('pv-0a1b2c3d-7');

  exited.release();

  await fetch(`${exited.origin}/exit`);
  await waitForCondition(() => ctx.lines.includes('pv-0a1b2c3d-7: the counting proxy exited 0'));

  // the hold asks for a new proxy just before the close; settled at once, so the hold's refusal
  // is held until the test reads it
  const holding = Promise.allSettled([proxies.holdProxy('pv-0a1b2c3d-7')]);

  await proxies.removeProxy('pv-0a1b2c3d-7');

  // read at once, as the close resolves
  const ended = started.map((child) => child.exitCode ?? child.signalCode);

  const [refused] = await holding;

  expect(refused).toMatchObject({
    status: 'rejected',
    reason: { message: 'the counting proxy for pv-0a1b2c3d-7 was stopped' },
  });

  expect(ended).toSatisfyAll((code: number | string | null) => code !== null);
});

test('it stops every proxy on shutdown, an idle stop under way included, before it resolves', async () => {
  const ctx = await setupTest();

  const io = buildSpendProxyIO();
  const started: ReturnType<typeof io.runProxy>[] = [];

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    {
      ...ctx.deps,
      io: {
        ...io,
        runProxy: (argv) => {
          const child = io.runProxy(argv);

          started.push(child);

          return child;
        },
      },
    },
  );

  // a stopped proxy cannot exit on the removal's SIGTERM, so the cleanup continues it first
  onTestFinished(async () => {
    started[0]?.kill('SIGCONT');

    await proxies.removeAll();
  });

  const first = await proxies.holdProxy('pv-0a1b2c3d-7');

  first.release();
  ctx.clock.advance(2_400_000);

  // a stopped process holds its SIGTERM until it continues, so the idle stop stays under way
  // while the shutdown starts
  const oldPID = started[0]?.pid ?? 0;

  process.kill(oldPID, 'SIGSTOP');

  await waitForCondition(() => readProcessStatus(oldPID).stopped);

  const sweeping = proxies.removeIdle();

  await waitForCondition(() => readProcessStatus(oldPID).pendingSignals.includes('SIGTERM'));

  const stopping = proxies.removeAll();

  process.kill(oldPID, 'SIGCONT');

  await stopping;

  // read at once, before the sweep's own wait can see the exit
  const ended = started[0]?.exitCode ?? started[0]?.signalCode;

  await sweeping;

  expect(ended).toBeOneOf([0, 'SIGTERM']);
});

test("it logs a failed read of a proxy's output, and keeps the proxy's origin", async () => {
  const ctx = await setupTest();

  const io = buildSpendProxyIO();
  const output = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();

  const stdout = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(
        new TextEncoder().encode(`${JSON.stringify({ event: 'proxy.started', port: 41_000 })}\n`),
      );

      output.resolve(controller);
    },
  });

  const proxies = createSpendProxies(
    {
      proxyPath: ctx.stubPath,
      directory: join(ctx.directory, 'spend'),
      upstream: 'https://models.example.test',
      model: 'model-small',
      prices: { input: 1, cache_write: 1.25, cache_write_1h: 2, cached_input: 0.1, output: 5 },
      limitDollars: 2,
      idleMs: 1_800_000,
    },
    {
      ...ctx.deps,
      io: {
        ...io,
        runProxy: (argv) => Object.defineProperty(io.runProxy(argv), 'stdout', { value: stdout }),
      },
    },
  );

  onTestFinished(() => proxies.removeAll());

  const hold = await proxies.holdProxy('pv-0a1b2c3d-7');
  const controller = await output.promise;

  controller.error(new Error('the pipe broke'));

  await waitForCondition(() => ctx.lines.length === 2);

  expect(hold.origin).toBe('http://127.0.0.1:41000');

  expect(ctx.lines).toStrictEqual([
    'pv-0a1b2c3d-7: {"event":"proxy.started","port":41000}',
    'read the output of the counting proxy of pv-0a1b2c3d-7 failed: Error: the pipe broke',
  ]);
});
