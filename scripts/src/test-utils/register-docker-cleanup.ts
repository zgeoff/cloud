import { registerTestCleanup } from '@zgeoff/testing';
import { run } from '@zgeoff/testing/process';

export interface DockerResources {
  readonly containers: readonly string[];
  readonly volumes?: readonly string[];
  readonly networks?: readonly string[];
}

// Removes a test's containers with their unnamed volumes, then its volumes and networks, as one cleanup when the test ends,
// so a volume never goes while a container holds it. A name never created is no error; a failed
// removal fails the test once the rest have run. The returned function runs the cleanup early.
export function registerDockerCleanup(resources: DockerResources): () => Promise<void> {
  return registerTestCleanup(async () => {
    const commands = [
      ['docker', 'rm', '-f', '-v', ...resources.containers],
      ...(resources.volumes ?? []).map((volume) => ['docker', 'volume', 'rm', '-f', volume]),
      ...(resources.networks ?? []).map((network) => ['docker', 'network', 'rm', '-f', network]),
    ];

    const failures: string[] = [];

    for (const command of commands) {
      const result = await run(command);

      if (result.exitCode !== 0) {
        failures.push(`${command.join(' ')} exited ${result.exitCode}: ${result.stderr}`);
      }
    }

    if (failures.length > 0) {
      throw new Error(`docker cleanup failed:\n${failures.join('')}`);
    }
  });
}
