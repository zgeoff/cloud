import { chmod, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { run } from '@zgeoff/testing/process';
import { runChecked } from './run-checked.ts';

export interface StubGitHubTokenAPI {
  // The test's own folder, which then holds ca.pem, the self-signed certificate that the stand-in
  // serves for the name api.github.com.
  readonly directory: string;

  readonly network: string;
  readonly container: string;

  // An image that carries bun, which runs the stand-in.
  readonly image: string;
}

// Runs as <container> on <network> under the alias api.github.com. A client trusts it with
// NODE_EXTRA_CA_CERTS naming a copy of <directory>/ca.pem. The caller removes both.
export async function startStubGitHubTokenAPI(stub: StubGitHubTokenAPI): Promise<void> {
  await runChecked([
    'openssl',
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=api.github.com',
    '-addext',
    'subjectAltName=DNS:api.github.com',
    '-keyout',
    join(stub.directory, 'key.pem'),
    '-out',
    join(stub.directory, 'ca.pem'),
  ]);

  await copyFile(
    join(import.meta.dir, 'serve-stub-github-token-api.ts'),
    join(stub.directory, 'server.ts'),
  );

  // the container's user reads each file through the read-only mount
  await chmod(stub.directory, 0o755);
  await chmod(join(stub.directory, 'key.pem'), 0o644);

  const network = await run(['docker', 'network', 'inspect', stub.network]);

  if (network.exitCode !== 0) {
    await runChecked(['docker', 'network', 'create', stub.network]);
  }

  await runChecked([
    'docker',
    'run',
    '-d',
    '--name',
    stub.container,
    '--network',
    stub.network,
    '--network-alias',
    'api.github.com',
    '--user',
    '0',
    '--read-only',
    '-v',
    `${stub.directory}:/stub:ro`,
    '--entrypoint',
    'bun',
    stub.image,
    '/stub/server.ts',
  ]);

  await waitFor(
    async () => {
      const logs = await runChecked(['docker', 'logs', stub.container]);

      if (!logs.stdout.split('\n').includes('listening')) {
        throw new Error(`its log holds ${logs.stdout}${logs.stderr}`);
      }
    },
    { label: `${stub.container} to listen`, timeoutMs: 30_000 },
  );
}
