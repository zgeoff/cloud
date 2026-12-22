import { registerTestCleanup } from '@zgeoff/testing';
import { run } from '@zgeoff/testing/process';

export interface DockerResources {
  readonly containers: readonly string[];
  readonly volumes?: readonly string[];
  readonly networks?: readonly string[];
}

// Removes a test's containers, then its volumes and networks, when the test ends. It runs as one
// cleanup, so a volume never goes while a container still holds it. A name that was never created
// is no error. The returned function runs the cleanup early, and the after-test run then skips it.
export function registerDockerCleanup(resources: DockerResources): () => Promise<void> {
  return registerTestCleanup(async () => {
    await run(['docker', 'rm', '-f', ...resources.containers]);

    for (const volume of resources.volumes ?? []) {
      await run(['docker', 'volume', 'rm', '-f', volume]);
    }

    for (const network of resources.networks ?? []) {
      await run(['docker', 'network', 'rm', network]);
    }
  });
}
