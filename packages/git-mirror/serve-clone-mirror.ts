import { chmod, rm } from 'node:fs/promises';
import { cloneMirrorContract } from '@atcx/contract/clone-mirror';
import { implement } from '@orpc/server';
import { RPCHandler } from '@orpc/server/fetch';
import type { CloneMirror } from './create-clone-mirror.ts';

interface CloneMirrorServer {
  readonly stop: () => Promise<void>;
}

// Serves cloneMirrorContract over oRPC's RPC protocol on a Unix socket. The socket's directory
// decides who connects, and the socket is group-writable for the atc daemon's group.
export async function serveCloneMirror(
  socketPath: string,
  mirror: CloneMirror,
): Promise<CloneMirrorServer> {
  const builder = implement(cloneMirrorContract);

  const router = builder.router({
    fetch: builder.fetch.handler((options) => mirror.answer(options.input)),
  });

  const handler = new RPCHandler(router);

  await rm(socketPath, { force: true });

  const server = Bun.serve({
    unix: socketPath,
    // oxlint-disable-next-line zgeoff/function-verb -- Bun.serve names its handler fetch
    fetch: async (request) => {
      const handled = await handler.handle(request, { context: {} });

      return handled.matched ? handled.response : new Response('not found', { status: 404 });
    },
  });

  await chmod(socketPath, 0o660);

  return { stop: () => server.stop(true) };
}
