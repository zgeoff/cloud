export interface RPCAnswer {
  readonly status: number;
  readonly body: unknown;
}

// One call to a boxxy server's procedure, such as `versions/put`, as the CLI sends it: oRPC's
// JSON body under the caller's bearer token, with any headers given beside it, such as the
// `imp-identity` header impd's broker adds.
export async function callBoxxyRPC(
  url: string,
  token: string,
  procedure: string,
  input: unknown,
  headers: Readonly<Record<string, string>> = {},
): Promise<RPCAnswer> {
  const response = await fetch(`${url}/rpc/${procedure}`, {
    method: 'POST',
    headers: { ...headers, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ json: input }),
  });

  const body: unknown = await response.json();

  return { status: response.status, body };
}
