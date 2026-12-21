export type LivePutReplay =
  | { readonly kind: 'none' }
  | { readonly kind: 'restored' }
  | { readonly kind: 'put' }
  | { readonly kind: 'failed'; readonly message: string };

export interface LivePutReplayInputs {
  // the server's own loopback URL
  readonly url: string;

  // the deploy caller's token, the one caller that puts versions
  readonly token: string;

  // the input of the last passing put, as the install keeps it
  readonly file: string;
  readonly fetch: typeof globalThis.fetch;
}

// Puts the last passing put again, so a store with no saved live version gets one. A failure leaves
// the server serving with no live version until hq's next put.
export async function runLivePutReplay(inputs: LivePutReplayInputs): Promise<LivePutReplay> {
  const saved = Bun.file(inputs.file);

  if (!(await saved.exists())) {
    return { kind: 'none' };
  }

  const body = `{"json":${await saved.text()}}`;

  const response = await inputs
    .fetch(`${inputs.url}/rpc/versions/put`, {
      method: 'POST',
      headers: { authorization: `Bearer ${inputs.token}`, 'content-type': 'application/json' },
      body,
    })
    .catch(String);

  if (typeof response === 'string') {
    return { kind: 'failed', message: `the put of the kept version failed: ${response}` };
  }

  if (!response.ok) {
    return {
      kind: 'failed',
      message: `the put of the kept version answered ${response.status}: ${await response.text()}`,
    };
  }

  return { kind: 'put' };
}
