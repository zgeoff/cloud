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
import { githubAPIURL } from './src/test-utils/github-api-url.ts';
import { holdGitHubAnswer } from './src/test-utils/hold-github-answer.ts';
import { github } from './src/test-utils/network.ts';
import { seedAppInstallation } from './src/test-utils/seed-app-installation.ts';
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

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
    files: { 'preview/compose.yaml': 'services:\n  web:\n    image: nginx\n' },
  });

  github.branches.seed({
    repo: 'acme/greenhouse',
    name: 'fern-beds',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  });

  github.pulls.seed({ repo: 'acme/greenhouse', number: 17, head: 'fern-beds' });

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

  expect(github.issueComments.list()).toStrictEqual([
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'acme/greenhouse',
      number: 17,
      body: expect.toInclude('**Preview:** http://geoffcloud:8417/acme/greenhouse/17'),
      createdAt: expect.toBeString(),
      updatedAt: expect.toBeString(),
    },
  ]);
});

test('it edits the same comment when a push moves the head of the pull request', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'acme/greenhouse',
    name: 'fern-beds',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });

  github.pulls.seed({ repo: 'acme/greenhouse', number: 17, head: 'fern-beds' });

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

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    parents: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.update(
    { repo: 'acme/greenhouse', name: 'fern-beds' },
    { sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' },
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

  expect(github.issueComments.list()).toStrictEqual([
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'acme/greenhouse',
      number: 17,
      body: expect.toInclude('Opening the link boots `bbbbbbb`'),
      createdAt: expect.toBeString(),
      updatedAt: expect.toBeString(),
    },
  ]);
});

test('it keeps a preview ended when a push arrives after its pull request closed', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  const installation = seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'acme/greenhouse',
    name: 'fern-beds',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });

  github.pulls.seed({ repo: 'acme/greenhouse', number: 17, head: 'fern-beds', state: 'closed' });

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    parents: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.update(
    { repo: 'acme/greenhouse', name: 'fern-beds' },
    { sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' },
  );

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

  expect(github.requests.map((sent) => `${sent.method} ${sent.path}`)).toStrictEqual([
    'GET /repos/acme/greenhouse/installation',
    `POST /app/installations/${installation.id}/access_tokens`,
    'GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  ]);
});

test('it keeps the newer head when an older push still reads GitHub as a newer one arrives', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    parents: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'acme/greenhouse',
    name: 'fern-beds',
    sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  });

  github.pulls.seed({ repo: 'acme/greenhouse', number: 17, head: 'fern-beds' });

  // the older head's compose read stalls on GitHub until the newer delivery is in
  const olderRead = holdGitHubAnswer(
    'GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  );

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

  const olderDone = ctx.handler(
    new Request('http://preview.test/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'pull_request',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'stub-webhook-secret').update(older).digest('hex')}`,
      },
      body: older,
    }),
  );

  await olderRead.reached;

  const newerDone = ctx.handler(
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
  // waits behind the older delivery and stores nothing until GitHub answers it
  for (
    let turn = 0;
    turn < 100 && ctx.store.findPreview({ repo: 'acme/greenhouse', number: 17 }) === null;
    turn += 1
  ) {
    await waitForImmediate();
  }

  olderRead.release();

  await Promise.all([olderDone, newerDone]);

  expect(ctx.store.findPreview({ repo: 'acme/greenhouse', number: 17 })?.headSHA).toBe(
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  );
});

test('it keeps a pull request ended when a push arrives after a close it saw before any head', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  const installation = seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'acme/greenhouse',
    name: 'fern-beds',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });

  github.pulls.seed({ repo: 'acme/greenhouse', number: 17, head: 'fern-beds', state: 'closed' });

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    parents: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.update(
    { repo: 'acme/greenhouse', name: 'fern-beds' },
    { sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' },
  );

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

  expect(github.requests.map((sent) => `${sent.method} ${sent.path}`)).toStrictEqual([
    'GET /repos/acme/greenhouse/installation',
    `POST /app/installations/${installation.id}/access_tokens`,
    'GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  ]);
});

test('it posts the ended comment again when GitHub redelivers a close', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'acme/greenhouse',
    name: 'fern-beds',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });

  github.pulls.seed({ repo: 'acme/greenhouse', number: 17, head: 'fern-beds', state: 'closed' });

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

  expect(github.issueComments.list()).toStrictEqual([
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'acme/greenhouse',
      number: 17,
      body: expect.toInclude('**Preview ended.**'),
      createdAt: expect.toBeString(),
      updatedAt: expect.toBeString(),
    },
  ]);
});

test('it refuses an unsigned delivery', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'acme/greenhouse',
    name: 'fern-beds',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  });

  github.pulls.seed({ repo: 'acme/greenhouse', number: 17, head: 'fern-beds' });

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
  expect(github.requests).toStrictEqual([]);
  expect(ctx.store.findPreview({ repo: 'acme/greenhouse', number: 17 })).toBeNull();
});

test('it refuses a delivery signed with another secret', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'acme/greenhouse',
    name: 'fern-beds',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  });

  github.pulls.seed({ repo: 'acme/greenhouse', number: 17, head: 'fern-beds' });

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
  expect(github.requests).toStrictEqual([]);
  expect(ctx.store.findPreview({ repo: 'acme/greenhouse', number: 17 })).toBeNull();
});

test('it refuses a delivery whose body changed after it was signed', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'acme/greenhouse',
    name: 'fern-beds',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  });

  github.pulls.seed({ repo: 'acme/greenhouse', number: 17, head: 'fern-beds' });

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
  expect(github.requests).toStrictEqual([]);
});

test('it posts nothing for a repository the service does not list', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  seedAppInstallation(['acme/orchard']);

  github.commits.seed({
    repo: 'acme/orchard',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'acme/orchard',
    name: 'fern-beds',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  });

  github.pulls.seed({ repo: 'acme/orchard', number: 17, head: 'fern-beds' });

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
  expect(github.requests).toStrictEqual([]);
});

test('it posts the link for a repository its owner wildcard lists', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  seedAppInstallation(['nursery/seedlings']);

  github.commits.seed({
    repo: 'nursery/seedlings',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'nursery/seedlings',
    name: 'fern-beds',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  });

  github.pulls.seed({ repo: 'nursery/seedlings', number: 3, head: 'fern-beds' });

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

  expect(github.issueComments.list()).toStrictEqual([
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'nursery/seedlings',
      number: 3,
      body: expect.toInclude('**Preview:** http://geoffcloud:8417/nursery/seedlings/3'),
      createdAt: expect.toBeString(),
      updatedAt: expect.toBeString(),
    },
  ]);
});

test('it posts nothing for a pull request from a fork', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  seedAppInstallation(['acme/greenhouse']);

  github.repos.seed({ fullName: 'stranger/greenhouse', parent: 'acme/greenhouse', private: true });

  github.commits.seed({
    repo: 'stranger/greenhouse',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'stranger/greenhouse',
    name: 'fern-beds',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  });

  github.pulls.seed({
    repo: 'acme/greenhouse',
    number: 17,
    headRepo: 'stranger/greenhouse',
    head: 'fern-beds',
  });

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

  expect(github.requests).toStrictEqual([]);
});

test('it posts nothing for a head commit without preview/compose.yaml', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  const installation = seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
    files: { 'README.md': '# greenhouse\n' },
  });

  github.branches.seed({
    repo: 'acme/greenhouse',
    name: 'fern-beds',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  });

  github.pulls.seed({ repo: 'acme/greenhouse', number: 17, head: 'fern-beds' });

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

  expect(github.requests.map((sent) => `${sent.method} ${sent.path}`)).toStrictEqual([
    'GET /repos/acme/greenhouse/installation',
    `POST /app/installations/${installation.id}/access_tokens`,
    'GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  ]);
});

test('it removes the imp and says the preview ended when the pull request closes', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'acme/greenhouse',
    name: 'fern-beds',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  });

  github.pulls.seed({ repo: 'acme/greenhouse', number: 17, head: 'fern-beds', state: 'closed' });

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

  expect(github.issueComments.list()).toStrictEqual([
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'acme/greenhouse',
      number: 17,
      body: expect.toInclude('**Preview ended.**'),
      createdAt: expect.toBeString(),
      updatedAt: expect.toBeString(),
    },
  ]);
});

test('it removes the counting proxy and its count with the imp when the pull request closes', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'acme/greenhouse',
    name: 'fern-beds',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  });

  github.pulls.seed({ repo: 'acme/greenhouse', number: 17, head: 'fern-beds', state: 'closed' });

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

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  github.branches.seed({
    repo: 'acme/greenhouse',
    name: 'fern-beds',
    sha: '4d2a7c1e9b0f3a5d6c8e7f1a2b3c4d5e6f7a8b9c',
  });

  github.pulls.seed({ repo: 'acme/greenhouse', number: 17, head: 'fern-beds', state: 'closed' });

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
  expect(github.requests).toStrictEqual([]);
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
  expect(github.requests).toStrictEqual([]);
});

test("it answers the App's installation delivery with no change and mints no token", async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);

  seedAppInstallation(['acme/greenhouse']);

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
  expect(github.requests).toStrictEqual([]);
});

test('it answers 404 on any path but /webhook', async () => {
  const impd = startPreviewImpd();

  const ctx = await setupTest(impd);
  const response = await ctx.handler(new Request('http://preview.test/acme/greenhouse/17'));

  expect(response.status).toBe(404);
});
