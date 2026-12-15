import { expect, mock, onTestFinished, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as waitForImmediate } from 'node:timers/promises';
import { systemClock } from '@zgeoff/std';
import { createFakeClock } from '@zgeoff/testing/clock';
import { buildGitHubClient } from './build-github-client.ts';
import { buildImpdClient } from './build-impd-client.ts';
import { createPreviewStore } from './create-preview-store.ts';
import { makeSlotLock } from './make-slot-lock.ts';
import { makeWebhookHandler } from './make-webhook-handler.ts';
import { composeFiles, installationTokens, issueComments } from './src/test-utils/constants.ts';
import { githubAPIURL } from './src/test-utils/github-api-url.ts';
import { startPreviewImpd } from './src/test-utils/start-preview-impd.ts';
import { stubApp } from './src/test-utils/stub-app.ts';
import type { PreviewDeps } from './types.ts';

async function setupTest<Impd extends { readonly url: string; readonly token: string }>(
  impd: Impd,
) {
  const directory = await mkdtemp(join(tmpdir(), 'preview-webhook-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  const store = createPreviewStore(join(directory, 'previews.sqlite'));

  onTestFinished(() => {
    store.close();
  });

  const clock = createFakeClock({ startMs: Date.parse('2026-10-15T09:00:00Z') });

  const deps: PreviewDeps = {
    settings: {
      baseURL: 'http://geoffcloud:8417',

      repos: new Set(['acme/greenhouse', 'nursery/*']),

      // the handler never reads the rest, which the link and the boot use
      slots: 1,
      idleMs: 1_800_000,
      impDomain: 'imps.example.test',
      impImage: 'base',
      impMemoryMib: 2048,
      impMaxMemoryMib: 2048,
      impGitHubSecret: 'gh',
      impModelSecret: null,
      healthTimeoutMs: 60_000,
      healthPollMs: 1000,
      buildTimeoutMs: 1_800_000,
    },
    spendProxies: null,
    store,
    impd: buildImpdClient(impd.url, impd.token),
    github: buildGitHubClient(githubAPIURL, stubApp, systemClock.now),

    webhookSecret: 'stub-webhook-secret',
    pendingBoots: new Set(),
    withSlotLock: makeSlotLock(),
    now: clock.now,
    sleep: clock.sleep,
    log: () => {},
  };

  return { handler: makeWebhookHandler(deps), deps, store, impd };
}

test('it posts one comment with the tailnet link when a pull request opens', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  composeFiles.set(
    'acme/greenhouse@4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
    'services:\n  web:\n    image: nginx\n',
  );

  const body = JSON.stringify({
    action: 'opened',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  const response = await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(body).digest('hex')}`,
      },
      body,
    }),
  );

  expect(response.status).toBe(204);

  expect(issueComments).toStrictEqual([
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'acme/greenhouse',
      number: 17,
      body: expect.toInclude('**Preview:** http://geoffcloud:8417/acme/greenhouse/17'),
    },
  ]);
});

test('it edits the same comment when a push moves the head of the pull request', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  composeFiles.set('acme/greenhouse@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'services: {}\n');
  composeFiles.set('acme/greenhouse@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'services: {}\n');

  const opened = JSON.stringify({
    action: 'opened',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(opened).digest('hex')}`,
      },
      body: opened,
    }),
  );

  const pushed = JSON.stringify({
    action: 'synchronize',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(pushed).digest('hex')}`,
      },
      body: pushed,
    }),
  );

  expect(issueComments).toStrictEqual([
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'acme/greenhouse',
      number: 17,
      body: expect.toInclude('Opening the link boots `bbbbbbb`'),
    },
  ]);
});

test('it keeps a preview ended when a push arrives after its pull request closed', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  composeFiles.set('acme/greenhouse@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'services: {}\n');

  ctx.store.upsertHead({
    repo: 'acme/greenhouse',
    number: 17,
    imp: 'pv-0a1b2c3d-17',
    headSHA: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });

  ctx.store.updatePhase({ repo: 'acme/greenhouse', number: 17 }, ['waiting'], { phase: 'ended' });

  const pushed = JSON.stringify({
    action: 'synchronize',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(pushed).digest('hex')}`,
      },
      body: pushed,
    }),
  );

  expect(ctx.store.findPreview({ repo: 'acme/greenhouse', number: 17 })).toMatchObject({
    headSHA: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    phase: 'ended',
  });

  expect(issueComments).toStrictEqual([]);
});

test('it keeps the newer head when an older push still reads GitHub as a newer one arrives', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  composeFiles.set('acme/greenhouse@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'services: {}\n');
  composeFiles.set('acme/greenhouse@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'services: {}\n');

  const reached = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();

  // the older head's compose read stalls until the newer delivery is in, then reads GitHub
  const handler = makeWebhookHandler({
    ...ctx.deps,
    github: {
      ...ctx.deps.github,
      readComposeFile: async (repo, sha) => {
        if (sha.startsWith('a')) {
          reached.resolve();

          await gate.promise;
        }

        return ctx.deps.github.readComposeFile(repo, sha);
      },
    },
  });

  const older = JSON.stringify({
    action: 'synchronize',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  const newer = JSON.stringify({
    action: 'synchronize',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  const olderDone = handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(older).digest('hex')}`,
      },
      body: older,
    }),
  );

  await reached.promise;

  const newerDone = handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(newer).digest('hex')}`,
      },
      body: newer,
    }),
  );

  // an unserialized newer delivery stores its head within 2 event-loop turns; a serialized one
  // waits behind the older delivery and stores nothing until the gate opens
  for (
    let turn = 0;
    turn < 100 && ctx.store.findPreview({ repo: 'acme/greenhouse', number: 17 }) === null;
    turn += 1
  ) {
    await waitForImmediate();
  }

  gate.resolve();

  await Promise.all([olderDone, newerDone]);

  expect(ctx.store.findPreview({ repo: 'acme/greenhouse', number: 17 })?.headSHA).toBe(
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  );
});

test('it keeps a pull request ended when a push arrives after a close it saw before any head', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  composeFiles.set('acme/greenhouse@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'services: {}\n');

  const closed = JSON.stringify({
    action: 'closed',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(closed).digest('hex')}`,
      },
      body: closed,
    }),
  );

  const pushed = JSON.stringify({
    action: 'synchronize',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(pushed).digest('hex')}`,
      },
      body: pushed,
    }),
  );

  expect(ctx.store.findPreview({ repo: 'acme/greenhouse', number: 17 })?.phase).toBe('ended');
  expect(issueComments).toStrictEqual([]);
});

test('it posts the ended comment again when GitHub redelivers a close', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  ctx.store.upsertHead({
    repo: 'acme/greenhouse',
    number: 17,
    imp: 'pv-0bcd7c17-17',
    headSHA: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });

  // the first close ended the record, then its comment failed
  ctx.store.updatePhase({ repo: 'acme/greenhouse', number: 17 }, ['waiting'], { phase: 'ended' });

  const closed = JSON.stringify({
    action: 'closed',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(closed).digest('hex')}`,
      },
      body: closed,
    }),
  );

  expect(issueComments).toStrictEqual([
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'acme/greenhouse',
      number: 17,
      body: expect.toInclude('**Preview ended.**'),
    },
  ]);
});

test('it refuses an unsigned delivery', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  composeFiles.set('acme/greenhouse@4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c', 'services: {}\n');

  const response = await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: { 'x-github-event': 'pull_request' },
      body: JSON.stringify({
        action: 'opened',
        number: 17,
        repository: { full_name: 'acme/greenhouse' },
        pull_request: {
          head: {
            sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
            repo: { full_name: 'acme/greenhouse' },
          },
        },
      }),
    }),
  );

  expect(response.status).toBe(401);
  expect(issueComments).toStrictEqual([]);
  expect(ctx.store.findPreview({ repo: 'acme/greenhouse', number: 17 })).toBeNull();
});

test('it refuses a delivery signed with another secret', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  composeFiles.set('acme/greenhouse@4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c', 'services: {}\n');

  const body = JSON.stringify({
    action: 'opened',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  const response = await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'a-guessed-secret').update(body).digest('hex')}`,
      },
      body,
    }),
  );

  expect(response.status).toBe(401);
  expect(issueComments).toStrictEqual([]);
  expect(ctx.store.findPreview({ repo: 'acme/greenhouse', number: 17 })).toBeNull();
});

test('it refuses a delivery whose body changed after it was signed', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  composeFiles.set('acme/greenhouse@4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c', 'services: {}\n');

  const signedBody = JSON.stringify({ action: 'labeled', number: 17 });

  const response = await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(signedBody).digest('hex')}`,
      },
      body: JSON.stringify({
        action: 'opened',
        number: 17,
        repository: { full_name: 'acme/greenhouse' },
        pull_request: {
          head: {
            sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
            repo: { full_name: 'acme/greenhouse' },
          },
        },
      }),
    }),
  );

  expect(response.status).toBe(401);
  expect(issueComments).toStrictEqual([]);
});

test('it posts nothing for a repository the service does not list', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  composeFiles.set('acme/orchard@4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c', 'services: {}\n');

  const body = JSON.stringify({
    action: 'opened',
    number: 17,
    repository: { full_name: 'acme/orchard' },
    pull_request: {
      head: {
        sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
        repo: { full_name: 'acme/orchard' },
      },
    },
  });

  const response = await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(body).digest('hex')}`,
      },
      body,
    }),
  );

  expect(response.status).toBe(204);
  expect(issueComments).toStrictEqual([]);
});

test('it posts the link for a repository its owner wildcard lists', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  composeFiles.set('nursery/seedlings@4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c', 'services: {}\n');

  const body = JSON.stringify({
    action: 'opened',
    number: 3,
    repository: { full_name: 'nursery/seedlings' },
    pull_request: {
      head: {
        sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
        repo: { full_name: 'nursery/seedlings' },
      },
    },
  });

  await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(body).digest('hex')}`,
      },
      body,
    }),
  );

  expect(issueComments).toStrictEqual([
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'nursery/seedlings',
      number: 3,
      body: expect.toInclude('**Preview:** http://geoffcloud:8417/nursery/seedlings/3'),
    },
  ]);
});

test('it posts nothing for a pull request from a fork', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  composeFiles.set('acme/greenhouse@4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c', 'services: {}\n');

  const body = JSON.stringify({
    action: 'opened',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
        repo: { full_name: 'stranger/greenhouse' },
      },
    },
  });

  await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(body).digest('hex')}`,
      },
      body,
    }),
  );

  expect(issueComments).toStrictEqual([]);
});

test('it posts nothing for a head commit without preview/compose.yaml', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  const body = JSON.stringify({
    action: 'opened',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(body).digest('hex')}`,
      },
      body,
    }),
  );

  expect(issueComments).toStrictEqual([]);
});

test('it removes the imp and says the preview ended when the pull request closes', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  ctx.store.upsertHead({
    repo: 'acme/greenhouse',
    number: 17,
    imp: 'pv-0bcd7c17-17',
    headSHA: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  });

  await ctx.impd.seedImp({ name: 'pv-0bcd7c17-17', grants: ['gh'] });

  const body = JSON.stringify({
    action: 'closed',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(body).digest('hex')}`,
      },
      body,
    }),
  );

  const heldImps = await ctx.impd.client.imps.list({});

  expect(heldImps).toStrictEqual([]);
  expect(ctx.store.findPreview({ repo: 'acme/greenhouse', number: 17 })?.phase).toBe('ended');

  expect(issueComments).toStrictEqual([
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'acme/greenhouse',
      number: 17,
      body: expect.toInclude('**Preview ended.**'),
    },
  ]);
});

test('it removes the counting proxy and its count with the imp when the pull request closes', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  const removeProxy = mock(async () => {});

  const handler = makeWebhookHandler({
    ...ctx.deps,
    spendProxies: {
      holdProxy: () => Promise.reject(new Error('a close starts no counting proxy')),
      removeProxy,
      removeIdle: () => Promise.resolve(),
      removeAll: () => Promise.resolve(),
    },
  });

  ctx.store.upsertHead({
    repo: 'acme/greenhouse',
    number: 17,
    imp: 'pv-0bcd7c17-17',
    headSHA: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  });

  const body = JSON.stringify({
    action: 'closed',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  await handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(body).digest('hex')}`,
      },
      body,
    }),
  );

  expect(removeProxy).toHaveBeenCalledExactlyOnceWith('pv-0bcd7c17-17');
});

test('it removes the imp of a closed pull request it holds no record of, and posts nothing', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  await ctx.impd.seedImp({ name: 'pv-0bcd7c17-17', state: 'sleeping', grants: ['gh'] });

  const body = JSON.stringify({
    action: 'closed',
    number: 17,
    repository: { full_name: 'acme/greenhouse' },
    pull_request: {
      head: {
        sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
        repo: { full_name: 'acme/greenhouse' },
      },
    },
  });

  await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(body).digest('hex')}`,
      },
      body,
    }),
  );

  const heldImps = await ctx.impd.client.imps.list({});

  expect(heldImps).toStrictEqual([]);
  expect(issueComments).toStrictEqual([]);
});

test('it answers a ping with no change', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  const body = JSON.stringify({ zen: 'Keep it logically awesome.', hook_id: 1 });

  const response = await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'ping',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(body).digest('hex')}`,
      },
      body,
    }),
  );

  expect(response.status).toBe(204);
  expect(issueComments).toStrictEqual([]);
});

test("it answers the App's installation delivery with no change and mints no token", async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  // GitHub sends every App this event when an account installs it, whatever events it subscribes to
  const body = JSON.stringify({
    action: 'created',
    installation: { id: 7001, account: { login: 'acme' } },
    repositories: [{ full_name: 'acme/greenhouse' }],
  });

  const response = await ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'installation',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(body).digest('hex')}`,
      },
      body,
    }),
  );

  expect(response.status).toBe(204);
  expect(installationTokens).toStrictEqual([]);
});

test('it answers 404 on any path but /webhook', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);
  const response = await ctx.handler(new Request('http://preview.test/acme/greenhouse/17'));

  expect(response.status).toBe(404);
});
