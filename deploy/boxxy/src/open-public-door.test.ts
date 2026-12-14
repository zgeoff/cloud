import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { authorizeTestClient } from '@boxxy/auth-oauth/test-utils/authorize-test-client';
import { openPublicDoor } from './open-public-door.ts';

// A door whose listener closes a connection after one idle second, in front of an MCP handler
// that answers after the delay a test gives it. Bun checks idle connections every few seconds, so a
// connection quiet for 5 seconds is closed for certain.
async function setupTest() {
  const folder = await mkdtemp(path.join(tmpdir(), 'boxxy-door-'));

  onTestFinished(() => rm(folder, { recursive: true, force: true }));

  const opened = await openPublicDoor({
    publicURL: 'https://boxxy.example.test',
    dbPath: path.join(folder, 'door', 'mcp-auth.db'),
    idleTimeoutSeconds: 1,
  });

  const serveSlowly = (delayMs: number) => {
    const serving = opened.serve(
      {
        serveMCP: () =>
          Promise.resolve(
            new Response(
              new ReadableStream({
                start: async (controller) => {
                  await Bun.sleep(delayMs);

                  controller.enqueue(new TextEncoder().encode('event: message\ndata: done\n\n'));
                  controller.close();
                },
              }),
              { headers: { 'content-type': 'text/event-stream' } },
            ),
          ),
      },
      0,
    );

    onTestFinished(serving.stop);

    return serving;
  };

  return { door: opened.door, serveSlowly };
}

test(
  'it delivers an MCP answer that stays quiet past the idle timeout',
  { timeout: 15_000 },
  async () => {
    const ctx = await setupTest();

    const serving = ctx.serveSlowly(5_000);

    const authorized = await authorizeTestClient(ctx.door.auth, { scopes: ['read'] });

    const answer = await fetch(`${serving.url}/mcp`, {
      method: 'POST',
      headers: {
        host: 'boxxy.example.test',
        authorization: `Bearer ${authorized.accessToken}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

    expect({ status: answer.status, body: await answer.text() }).toStrictEqual({
      status: 200,
      body: 'event: message\ndata: done\n\n',
    });
  },
);
