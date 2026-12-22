import { join } from 'node:path';
import { registerTestCleanup } from '@zgeoff/testing';
import { z } from 'zod';
import { runChecked } from './run-checked.ts';

export interface StubGitHubAPI {
  readonly port: number;

  // The self-signed certificate, for 127.0.0.1, that the stand-in serves.
  readonly certificate: string;

  // One line per request it answers: "GET <path>", or "POST /api/graphql RepositoryReleaseByTag
  // tagName=<tag>". The query's text is gh's own and is not recorded.
  readonly requests: readonly string[];

  // "<method> <path>" for each request it refused.
  readonly unexpected: readonly string[];
}

// A GitHub Enterprise API with no releases, for the two lookups `gh release download` sends at
// once. Run gh with GH_HOST, SSL_CERT_FILE, an empty SSL_CERT_DIR and GH_TELEMETRY=0, DO_NOT_TRACK=1
// and GH_NO_UPDATE_NOTIFIER=1 (`gh help environment`, 2.99.0), so nothing leaves the machine.
export async function startStubGitHubAPI(directory: string): Promise<StubGitHubAPI> {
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

  const requests: string[] = [];
  const unexpected: string[] = [];

  const lookup = z.object({
    query: z.string().startsWith('query RepositoryReleaseByTag('),
    variables: z.object({ tagName: z.string() }),
  });

  const answerRefusal = (method: string, path: string): Response => {
    unexpected.push(`${method} ${path}`);

    return Response.json(
      { message: `stub-github-api: unexpected ${method} ${path}` },
      { status: 500 },
    );
  };

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: { cert: Bun.file(certificate), key: Bun.file(key) },
    fetch: async (request) => {
      const path = new URL(request.url).pathname;

      if (
        request.method === 'GET' &&
        /^\/api\/v3\/repos\/[^/]+\/[^/]+\/releases\/tags\/[^/]+$/u.test(path)
      ) {
        requests.push(`GET ${path}`);

        return Response.json(
          {
            message: 'Not Found',
            documentation_url:
              'https://docs.github.com/rest/releases/releases#get-a-release-by-tag-name',
            status: '404',
          },
          { status: 404 },
        );
      }

      const payload: unknown = await request.json().catch(() => null);

      const body = lookup.safeParse(payload);

      if (request.method === 'POST' && path === '/api/graphql' && body.success) {
        requests.push(`POST ${path} RepositoryReleaseByTag tagName=${body.data.variables.tagName}`);

        return Response.json({ data: { repository: { release: null } } });
      }

      return answerRefusal(request.method, path);
    },
  });

  registerTestCleanup(async () => {
    await server.stop(true);
  });

  const port = server.port;

  if (port === undefined) {
    throw new Error('the stand-in has no port');
  }

  return { port, certificate, requests, unexpected };
}
