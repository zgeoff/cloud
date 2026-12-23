import { join } from 'node:path';
import { createFakeGitHub } from '@zgeoff/testing/github';
import type { FakeGitHub } from '@zgeoff/testing/github';
import { runChecked } from './run-checked.ts';

export interface StubGitHubEnterprise {
  readonly github: FakeGitHub;

  // 127.0.0.1 and the port, as GH_HOST takes it.
  readonly host: string;

  // The path of the self-signed certificate, for 127.0.0.1, that the server serves.
  readonly certificate: string;
}

// A GitHub Enterprise host on loopback, for a real gh. Run gh with GH_HOST, a seeded token in
// GH_ENTERPRISE_TOKEN, SSL_CERT_FILE, an empty SSL_CERT_DIR and GH_TELEMETRY=0, DO_NOT_TRACK=1 and
// GH_NO_UPDATE_NOTIFIER=1 (`gh help environment`, 2.99.0), so nothing leaves the machine.
export async function startStubGitHubEnterprise(directory: string): Promise<StubGitHubEnterprise> {
  const certificate = join(directory, 'cert.pem');
  const key = join(directory, 'key.pem');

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
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
    '-keyout',
    key,
    '-out',
    certificate,
  ]);

  const github = createFakeGitHub({ apiURL: 'https://127.0.0.1/api/v3' });

  const server = github.startServer({
    tls: { cert: await Bun.file(certificate).text(), key: await Bun.file(key).text() },
  });

  return { github, host: new URL(server.url).host, certificate };
}
