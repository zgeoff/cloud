import { join } from 'node:path';

// Starts the compiled API on an empty store and asks for the change feed that the deployment
// names. The route answers 503 for a declared feed that has no current version yet, and 404 for a
// consumer the deployment leaves out of `feeds`, so the two answers show that the compiled binary
// serves exactly the declared feed. The API sets no credential check on /rpc.
export async function checkFeedRoute(binDirectory: string, workDirectory: string): Promise<void> {
  const storeDirectory = join(workDirectory, 'feed-store');
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port;

  await probe.stop(true);

  const api = Bun.spawn([join(binDirectory, 'pepys-api')], {
    env: {
      PATH: process.env['PATH'] ?? '',
      PEPYS_STORE_DIR: storeDirectory,
      PEPYS_API_PORT: String(port),
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  try {
    const declared = await readStatus(`http://127.0.0.1:${port}/rpc/feeds/github_workflow_status`);
    const undeclared = await readStatus(`http://127.0.0.1:${port}/rpc/feeds/github_pull_request`);

    if (declared !== 503 || undeclared !== 404) {
      throw new Error(
        `the compiled pepys-api answered ${declared} for the declared feed and ${undeclared} for another consumer, not 503 and 404`,
      );
    }
  } finally {
    api.kill();

    await api.exited;
  }
}

// retries while the API starts, up to 20 seconds
async function readStatus(url: string): Promise<number> {
  const deadline = Date.now() + 20_000;

  for (;;) {
    try {
      const response = await fetch(url, { redirect: 'manual' });

      return response.status;
    } catch (error) {
      if (Date.now() > deadline) {
        throw new Error(`the compiled pepys-api never answered ${url}`, { cause: error });
      }

      await Bun.sleep(200);
    }
  }
}
