import { expect, mock, test } from 'bun:test';
import { waitFor } from '@zgeoff/testing';
import { createFakeClock } from '@zgeoff/testing/clock';
import { startSharedImpdWithinLimit } from './start-shared-impd-within-limit.ts';
import type { SharedImpdTokenInput } from './start-shared-impd-within-limit.ts';

function setupTest() {
  const clock = createFakeClock();
  const logError = mock<(message: string, error: unknown) => void>();

  return { clock, logError };
}

test('it resolves with the impd and the manage token it mints when the impd starts within the limit', async () => {
  const ctx = setupTest();

  const create = mock<(input: SharedImpdTokenInput) => Promise<{ readonly secret: string }>>(() =>
    Promise.resolve({ secret: 'minted' }),
  );

  const impd = { client: { tokens: { create } }, stop: mock(() => Promise.resolve()) };

  const started = await startSharedImpdWithinLimit({
    startImpd: () => Promise.resolve(impd),
    clock: ctx.clock,
    limitMs: 300,
    logError: ctx.logError,
  });

  expect(started).toStrictEqual({ impd, token: 'minted' });
  expect(create.mock.calls).toStrictEqual([[{ name: 'scripts-test', scope: 'manage' }]]);
  expect(ctx.clock.countPending()).toBe(0);
});

test('it rejects with an error that names the impd start when the impd does not start within the limit', async () => {
  const ctx = setupTest();

  const starting = startSharedImpdWithinLimit({
    startImpd: () => new Promise<never>(() => {}),
    clock: ctx.clock,
    limitMs: 300,
    logError: ctx.logError,
  });

  ctx.clock.advance(300);

  await expect(starting).rejects.toThrowWithMessage(
    Error,
    'the shared impd did not start within 0.3 s',
  );
});

test('it stops an impd that starts after the limit once, and mints it no token', async () => {
  const ctx = setupTest();

  const create = mock<(input: SharedImpdTokenInput) => Promise<{ readonly secret: string }>>(() =>
    Promise.resolve({ secret: 'minted' }),
  );

  const impd = { client: { tokens: { create } }, stop: mock(() => Promise.resolve()) };
  const impdStart = Promise.withResolvers<typeof impd>();

  const starting = startSharedImpdWithinLimit({
    startImpd: () => impdStart.promise,
    clock: ctx.clock,
    limitMs: 300,
    logError: ctx.logError,
  });

  ctx.clock.advance(300);

  const outcome = await Promise.allSettled([starting]);

  expect(outcome).toMatchObject([
    { status: 'rejected', reason: { message: 'the shared impd did not start within 0.3 s' } },
  ]);

  impdStart.resolve(impd);

  await waitFor(() => {
    expect(impd.stop).toHaveBeenCalledTimes(1);
  });

  expect(create).not.toHaveBeenCalled();
});

test('it stops an impd whose token is minted after the limit once', async () => {
  const ctx = setupTest();
  const mint = Promise.withResolvers<{ readonly secret: string }>();

  const create = mock<(input: SharedImpdTokenInput) => Promise<{ readonly secret: string }>>(
    () => mint.promise,
  );

  const impd = { client: { tokens: { create } }, stop: mock(() => Promise.resolve()) };

  const starting = startSharedImpdWithinLimit({
    startImpd: () => Promise.resolve(impd),
    clock: ctx.clock,
    limitMs: 300,
    logError: ctx.logError,
  });

  await waitFor(() => {
    expect(create).toHaveBeenCalledTimes(1);
  });

  ctx.clock.advance(300);

  const outcome = await Promise.allSettled([starting]);

  expect(outcome).toMatchObject([
    { status: 'rejected', reason: { message: 'the shared impd did not start within 0.3 s' } },
  ]);

  await waitFor(() => {
    expect(impd.stop).toHaveBeenCalledTimes(1);
  });

  mint.resolve({ secret: 'minted' });

  await mint.promise;

  expect(impd.stop).toHaveBeenCalledTimes(1);
});

test('it rejects with the mint error and logs the stop error when both fail', async () => {
  const ctx = setupTest();

  const stopError = new Error('stop failed');

  const create = mock<(input: SharedImpdTokenInput) => Promise<{ readonly secret: string }>>(() =>
    Promise.reject(new Error('mint failed')),
  );

  const impd = {
    client: { tokens: { create } },
    stop: mock(() => Promise.reject(stopError)),
  };

  const starting = startSharedImpdWithinLimit({
    startImpd: () => Promise.resolve(impd),
    clock: ctx.clock,
    limitMs: 300,
    logError: ctx.logError,
  });

  const outcome = await Promise.allSettled([starting]);

  expect(outcome).toMatchObject([{ status: 'rejected', reason: { message: 'mint failed' } }]);

  await waitFor(() => {
    expect(ctx.logError.mock.calls).toStrictEqual([
      ['the shared impd did not stop after its start failed', stopError],
    ]);
  });
});

test('it rejects with the start error and leaves no deadline pending when the start throws', async () => {
  const ctx = setupTest();

  const starting = startSharedImpdWithinLimit({
    startImpd: () => {
      throw new Error('start failed');
    },
    clock: ctx.clock,
    limitMs: 300,
    logError: ctx.logError,
  });

  const outcome = await Promise.allSettled([starting]);

  expect(outcome).toMatchObject([{ status: 'rejected', reason: { message: 'start failed' } }]);
  expect(ctx.clock.countPending()).toBe(0);
});
