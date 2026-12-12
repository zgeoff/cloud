import type { ContractClient, ContractInputs, ContractOutputs } from '@heynixie/contract';
import { ORPCError } from '@orpc/client';
import { RPCLinkCodec } from '@orpc/client/standard';
import { match } from 'ts-pattern';
import { buildNixieHeaders } from '../build-nixie-headers.ts';

// The procedures and their types come from nixie's contract package, so a procedure that nixie
// drops or renames fails the type check. In the client type a procedure is a function and a
// group is an object, which the input and output types cannot tell apart.
type ToProcedure<Router, Prefix extends string = ''> = {
  [Key in keyof Router & string]: Router[Key] extends (...args: never[]) => unknown
    ? `${Prefix}${Key}`
    : ToProcedure<Router[Key], `${Prefix}${Key}/`>;
}[keyof Router & string];

export type NixieProcedure = ToProcedure<ContractClient>;

type FindByPath<Router, Path extends string> = Path extends `${infer Group}/${infer Rest}`
  ? Group extends keyof Router
    ? FindByPath<Router[Group], Rest>
    : never
  : Path extends keyof Router
    ? Router[Path]
    : never;

// it distributes over a union of procedures, so a request for any one of several procedures takes
// any one of their inputs
export type NixieInput<Procedure extends NixieProcedure> = Procedure extends NixieProcedure
  ? FindByPath<ContractInputs, Procedure>
  : never;

export type NixieOutput<Procedure extends NixieProcedure> = FindByPath<ContractOutputs, Procedure>;

export interface NixieRequest<Procedure extends NixieProcedure> {
  readonly url: string;
  readonly token: string | null;
  readonly procedure: Procedure;
  readonly input: NixieInput<Procedure>;
  readonly signal?: AbortSignal;
}

export type NixieAnswer =
  | { readonly ok: true; readonly output: unknown }
  | {
      readonly ok: false;
      readonly code: string | null;

      // null and false when the body is no RPC error, such as a proxy's own 401
      readonly isDefined: boolean;
    };

interface NixieContext {
  readonly url: string;
  readonly token: string | null;
}

// oRPC's codec builds only the path, so the request joins it to the base URL's origin. The
// procedure's path goes under rpc/ below the base URL's own path, which a proxy such as the k3s
// API's service proxy puts in front of nixie's
const codec = new RPCLinkCodec<NixieContext>({
  url: (options) => toRPCPath(options.context.url),
  headers: (options) => buildNixieHeaders(options.context.token),
});

export async function encodeNixieRequest<Procedure extends NixieProcedure>(
  request: Readonly<NixieRequest<Procedure>>,
): Promise<Request> {
  const encoded = await codec.encodeInput(request.input, request.procedure.split('/'), {
    context: { url: request.url, token: request.token },
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  });

  // oRPC encodes an input with a file in it as a form, but the contract types every input that
  // these calls send as JSON
  const body = encoded.body === undefined ? undefined : JSON.stringify(encoded.body);
  const headers = toHeaders(encoded.headers);

  // oRPC 2's own client sends a call with no input with neither a body nor a content type
  if (body === undefined) {
    headers.delete('content-type');
  }

  // the path joins the origin as text, because a path that starts with // would name another host
  return new Request(`${new URL(request.url).origin}${encoded.url}`, {
    method: encoded.method,
    headers,
    ...(body === undefined ? {} : { body }),
    ...(encoded.signal === undefined ? {} : { signal: encoded.signal }),
  });
}

export async function decodeNixieAnswer(status: number, text: string): Promise<NixieAnswer> {
  const decoded = await codec
    .decodeResponse({
      status,
      headers: {},
      resolveBody: () => Promise.try(() => parseBody(text)),
    })
    .catch((error: unknown) => ({ kind: 'error' as const, error }));

  return match(decoded)
    .with({ kind: 'output' }, (answer) => ({ ok: true as const, output: answer.output }))
    .with({ kind: 'error' }, (answer) => toRefusal(answer.error))
    .exhaustive();
}

function toRPCPath(url: string): `/${string}` {
  const base = new URL('rpc', toDirectoryURL(url));

  return `/${base.pathname.slice(1)}${base.search}`;
}

function toDirectoryURL(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

function toRefusal(error: unknown): NixieAnswer {
  if (!(error instanceof ORPCError)) {
    return { ok: false, code: null, isDefined: false };
  }

  const code: unknown = error.code;

  return { ok: false, code: typeof code === 'string' ? code : null, isDefined: error.defined };
}

function toHeaders(
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
): Headers {
  const result = new Headers();

  for (const [name, value] of Object.entries(headers)) {
    for (const item of typeof value === 'string' ? [value] : (value ?? [])) {
      result.append(name, item);
    }
  }

  return result;
}

function parseBody(text: string): unknown {
  // an empty body reads as no body, as oRPC's fetch adapter reads it
  if (text === '') {
    return undefined;
  }

  // text that is not JSON throws, which the codec reports as a body it cannot parse
  const value: unknown = JSON.parse(text);

  return value;
}
