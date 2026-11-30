import { expect, onTestFinished, test } from 'bun:test';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { CloneMirrorClient } from '@atcx/contract/clone-mirror';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { serveCloneMirror } from './serve-clone-mirror.ts';
import { createTestMirror } from './src/test-utils/create-test-mirror.ts';

async function setupTest() {
  const testMirror = await createTestMirror();
  const origin = await testMirror.createOrigin('example-org/widgets');
  const sha = await origin.commit('main', 'one.txt');

  const socketPath = join(testMirror.stateDirectory, 'rpc.sock');

  const server = await serveCloneMirror(socketPath, testMirror.mirror);

  onTestFinished(() => server.stop());

  const link = new RPCLink({
    url: 'http://git-mirror',
    // oxlint-disable-next-line zgeoff/function-verb -- RPCLink names its transport option fetch
    fetch: (request) => fetch(request, { unix: socketPath }),
  });

  const client: CloneMirrorClient = createORPCClient(link);

  return { ...testMirror, client, sha, socketPath };
}

test('#serveCloneMirror answers the contract over oRPC on the Unix socket', async () => {
  const ctx = await setupTest();

  const url = 'https://github.com/example-org/widgets';

  await ctx.client.fetch({ url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const answer = await ctx.client.fetch({ url, ref: 'main' });

  expect(answer).toStrictEqual({
    ok: true,
    url: 'git://169.254.77.1:9418/github.com/example-org/widgets.git',
    sha: ctx.sha,
    branch: 'main',
  });
});

test('#serveCloneMirror answers ok: false for a URL that is not a github.com repo URL', async () => {
  const ctx = await setupTest();
  const answer = await ctx.client.fetch({ url: 'file:///etc', ref: 'main' });

  expect(answer).toStrictEqual({ ok: false, reason: 'the URL is not a github.com repo URL' });
});

test('#serveCloneMirror makes its socket readable and writable by the owner and the group alone', async () => {
  const ctx = await setupTest();
  const info = await stat(ctx.socketPath);

  expect(info.mode & 0o777).toBe(0o660);
});
