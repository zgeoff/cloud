import { onTestFinished } from 'bun:test';

interface ScriptedImpdCall {
  readonly procedure: string;
  readonly body: unknown;
  readonly authorization: string | null;
}

interface ScriptedImpd {
  readonly url: string;
  readonly calls: readonly ScriptedImpdCall[];
}

type ScriptedAnswer = Response | Promise<Response>;

// answers each procedure with the responses a test lists for it, in order, so a test can play an impd
// that start-stub-impd.ts, which holds imps as today's impd does, cannot
export function startScriptedImpd(
  answers: Readonly<Record<string, readonly ScriptedAnswer[]>>,
): ScriptedImpd {
  const calls: ScriptedImpdCall[] = [];

  const left = new Map(Object.entries(answers).map(([name, list]) => [name, [...list]]));

  const answerCall = async (request: Request): Promise<Response> => {
    const procedure = new URL(request.url).pathname.replace('/rpc/', '');

    calls.push({
      procedure,
      body: await request.json(),
      authorization: request.headers.get('authorization'),
    });

    // impd's own words for a name it doesn't know, which the sender compares
    return left.get(procedure)?.shift() ?? new Response('not found', { status: 404 });
  };

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: answerCall,
  });

  onTestFinished(() => server.stop(true));

  return { url: `http://127.0.0.1:${String(server.port)}`, calls };
}
