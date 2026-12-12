export interface RPCAnswer {
  readonly status: number;
  readonly body: unknown;
}

// One call to a boxxy server's procedure, such as `versions/put`, as the CLI sends it: oRPC's
// JSON body under the caller's bearer token.
export async function callBoxxyRPC(
  url: string,
  token: string,
  procedure: string,
  input: unknown,
): Promise<RPCAnswer> {
  const response = await fetch(`${url}/rpc/${procedure}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ json: input }),
  });

  const body: unknown = await response.json();

  return { status: response.status, body };
}
