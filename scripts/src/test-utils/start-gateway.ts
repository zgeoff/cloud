import { runChecked } from './run-checked.ts';
import { waitForReady } from './wait-for-ready.ts';

// As infra/cluster/build-atc-gateway-spec.ts runs the Deployment. The caller creates the
// <name>-state volume and <tree>/registry, and removes the container and volume.
export async function startGateway(name: string, tree: string, image: string): Promise<void> {
  await runChecked([
    'docker',
    'run',
    '-d',
    '--name',
    name,
    '--read-only',
    '--security-opt',
    'no-new-privileges',
    '--cap-drop',
    'ALL',
    '--tmpfs',
    '/run/atc:uid=65532,gid=65532',
    '--tmpfs',
    '/tmp:exec',
    '--tmpfs',
    '/home/nonroot/.config:uid=65532,gid=65532',
    '-v',
    `${name}-state:/home/nonroot/.local/state/atc`,
    '-v',
    `${tree}/registry:/etc/atc-gateway:ro`,
    '-p',
    '127.0.0.1::8414',
    '-e',
    'ATC_GATEWAY_TOKEN_GEOFFCLOUD=fixture-only',
    '-e',
    'ATC_GATEWAY_STATE_DIR=/home/nonroot/.local/state/atc',
    image,
    'serve',
    '--host',
    '0.0.0.0',
    '--port',
    '8414',
    '--public-url',
    'https://atc.fixture.invalid',
    '--registry',
    '/etc/atc-gateway/registry.json',
    '--state-dir',
    '/home/nonroot/.local/state/atc',
  ]);

  await waitForReady(name, { timeoutMs: 30_000 });
}
