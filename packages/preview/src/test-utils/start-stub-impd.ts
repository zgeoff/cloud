import { onTestFinished } from 'bun:test';
import type { ServerWebSocket } from 'bun';
import { http } from 'msw';
import { match } from 'ts-pattern';
import { z } from 'zod';
import type { StubApp } from './build-stub-proxy-response.ts';
import { buildStubProxyResponse } from './build-stub-proxy-response.ts';
import { network as mockNetwork } from './network.ts';

// impd's API on loopback, as zgeoff/impz v2.3.0 serves @impz/client 2.3.0: oRPC procedures
// with each Date in `meta`, and /exec opened by a single-use exec.ticket or the bearer token. Tests
// seed imps and answer guest commands; any other procedure fails with a 500.
interface StubImp {
  readonly name: string;
  state: 'creating' | 'running' | 'sleeping' | 'stopped' | 'error';

  // ISO times; impd sets both when it creates the imp, so neither is ever empty
  readonly createdAt: string;
  lastActiveAt: string;

  // an ISO time; impd sets it on each request through its wake proxy, and returns no time before
  // the first
  lastRequestAt: string | null;
  httpPort: number;
  readonly image: string;
  readonly memoryMib: number;

  // what an elastic imp may grow to; impd boots an imp created without it at fixed memory
  readonly maxMemoryMib?: number;
  readonly backup: boolean;
  readonly grants: string[];
}

interface StubCommand {
  readonly imp: string;
  readonly argv: readonly string[];
  readonly require: readonly string[];
}

interface StubCommandAnswer {
  readonly code: number | null;
  readonly stdout?: string;
  readonly stderr?: string;
}

// the imp a redeemed ticket opens, or null for a socket the bearer token opened, which may open any
interface ExecSocketData {
  readonly ticketImp: string | null;
}

interface StubOperation {
  readonly id: string;
  readonly kind: 'imp.create';
  readonly impId: string;
  readonly parentId: null;
  readonly principal: null;
  readonly retryKey: null;
  readonly state: 'succeeded';
  readonly currentStep: null;
  readonly steps: readonly never[];
  readonly result: null;
  readonly error: null;
  readonly cancelRequested: false;
  readonly revision: number;
  readonly createdAt: Date;
  readonly startedAt: Date;
  readonly endedAt: Date;
}

export interface StubImpd {
  readonly url: string;
  readonly token: string;
  readonly imps: Map<string, StubImp>;

  // the ended record of each create, by its ID, which outlives the imp
  readonly operations: Map<string, StubOperation>;

  readonly impDomain: string;
  readonly apps: Map<string, StubApp>;

  // every request through the wake proxy, as `<method> <url>`, in order
  readonly proxied: string[];

  readonly now: () => Date;

  // every procedure call, as `<router>/<procedure> <name>`, or the procedure alone for one that
  // names no imp, in order
  readonly calls: string[];
  readonly commands: StubCommand[];

  answerCommand: (command: StubCommand) => StubCommandAnswer;

  // live exec tickets, each to the imp it was issued for; a ticket redeems once
  readonly tickets: Map<string, string>;

  // the path filter of each filtered grant, as `<imp> <secret>`; a grant again with a filter
  // replaces it, as impd's does
  readonly grantPaths: Map<string, readonly string[]>;

  // the egress mode of each imp whose create or policy change named one; impd gives any other its
  // default, open
  readonly egressModes: Map<string, string>;

  // the host each secret gives a credential for; impd refuses a grant whose host another of the
  // imp's grants already covers, and a secret with no host here clashes with none
  readonly secretHosts: Map<string, string>;
}

const procedureBodySchema = z.object({ json: z.record(z.string(), z.unknown()).optional() });

interface StubImpdOptions {
  readonly now?: () => Date;
}

export function startStubImpd(options: StubImpdOptions = {}): StubImpd {
  const token = 'imp_stubpreview.stub-secret';

  const stub: StubImpd = {
    url: '',
    token,
    imps: new Map(),
    operations: new Map(),
    impDomain: 'imps.example.test',
    apps: new Map(),
    proxied: [],
    now: options.now ?? (() => new Date()),
    calls: [],
    commands: [],
    answerCommand: () => ({ code: 0 }),
    tickets: new Map(),
    grantPaths: new Map(),
    egressModes: new Map(),
    secretHosts: new Map(),
  };

  const answerRequest = async (request: Request, bunServer: Bun.Server<ExecSocketData>) => {
    const url = new URL(request.url);

    if (url.pathname === '/exec') {
      return createExecSocket(stub, request, bunServer);
    }

    if (request.headers.get('authorization') !== `Bearer ${token}`) {
      return buildRPCError(401, 'UNAUTHORIZED', 'missing or wrong token');
    }

    const procedure = url.pathname.replace(/^\/rpc\//u, '');

    // a procedure without input, such as system.info, comes with no body
    const text = await request.text();

    const raw: unknown = text === '' ? {} : JSON.parse(text);
    const body = procedureBodySchema.safeParse(raw);

    if (!body.success) {
      return buildRPCError(400, 'BAD_REQUEST', 'Input validation failed');
    }

    return buildProcedureResponse(stub, procedure, body.data.json ?? {});
  };

  const server = Bun.serve<ExecSocketData>({
    hostname: '127.0.0.1',
    port: 0,
    fetch: answerRequest,
    websocket: {
      message: (socket: ServerWebSocket<ExecSocketData>, raw) => {
        runStubCommand(stub, socket, raw);
      },
    },
  });

  onTestFinished(() => server.stop(true));

  const url = `http://127.0.0.1:${server.port}`;

  mockNetwork.use(
    http.all(`https://*.${stub.impDomain}/*`, (info) => buildStubProxyResponse(stub, info.request)),
  );

  return Object.assign(stub, { url });
}

function createExecSocket(
  stub: StubImpd,
  request: Request,
  bunServer: Bun.Server<ExecSocketData>,
): Response | undefined {
  const ticket = new URL(request.url).searchParams.get('ticket');

  const ticketImp = ticket === null ? null : (stub.tickets.get(ticket) ?? null);

  if (ticket !== null) {
    stub.tickets.delete(ticket);
  }

  const authorized = request.headers.get('authorization') === `Bearer ${stub.token}`;

  if (ticketImp === null && !authorized) {
    // impd answers a refused upgrade with a 401 before any socket opens
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  return bunServer.upgrade(request, { data: { ticketImp } })
    ? undefined
    : new Response('not a WebSocket\n', { status: 400 });
}

function buildRPCError(status: number, code: string, message: string): Response {
  // oRPC 2's error body: the error's JSON in the envelope, with its status as the HTTP status
  // only; a client refuses a body whose JSON holds any key past defined, code, message and data
  return Response.json({ json: { defined: true, code, message } }, { status });
}

// the version system.info reports: the impd the host pins
const stubImpdVersion = '2.3.0';
const grantFilterSchema = z.object({ paths: z.array(z.string()).optional() });

const egressPolicySchema = z.object({
  mode: z.enum(['open', 'public', 'box', 'none']),
  allow: z.array(z.string()).default([]),
});

function buildProcedureResponse(
  stub: StubImpd,
  procedure: string,
  input: Record<string, unknown>,
): Response {
  const name = typeof input['name'] === 'string' ? input['name'] : null;
  const call = name === null ? procedure : `${procedure} ${name}`;

  stub.calls.push(call);

  if (procedure === 'system/info') {
    return buildRPCResult({ version: stubImpdVersion, features: { execRequire: true } });
  }

  if (procedure === 'imps/list') {
    return buildRPCResult([...stub.imps.values()].map((each) => toImpRecord(each)));
  }

  const imp = name === null ? undefined : stub.imps.get(name);

  if (procedure === 'imps/create') {
    if (imp !== undefined) {
      return buildRPCError(409, 'CONFLICT', `an imp named ${name} exists`);
    }

    const createdAt = stub.now().toISOString();

    const created: StubImp = {
      name: String(name),
      state: 'running',
      createdAt,
      lastActiveAt: createdAt,
      lastRequestAt: null,
      httpPort: Number(input['httpPort'] ?? 8080),
      image: String(input['image']),
      memoryMib: Number(input['memoryMib']),
      ...(input['maxMemoryMib'] !== undefined && { maxMemoryMib: Number(input['maxMemoryMib']) }),
      backup: input['backup'] !== false,
      grants: [],
    };

    const policy = egressPolicySchema.safeParse(input['policy']);

    stub.imps.set(created.name, created);

    if (policy.success) {
      stub.egressModes.set(created.name, policy.data.mode);
    }

    const operation = buildCreateOperation(created.name, stub.now());

    stub.operations.set(operation.id, operation);

    return buildRPCResult({ ...operation, state: 'running', revision: 1, endedAt: null });
  }

  if (procedure === 'operations/wait') {
    const id = String(input['id']);
    const operation = stub.operations.get(id);

    return operation === undefined
      ? buildRPCError(404, 'NOT_FOUND', `operation ${id} not found`)
      : buildRPCResult(operation);
  }

  if (imp === undefined) {
    return buildRPCError(404, 'NOT_FOUND', `no imp named ${name}`);
  }

  return match(procedure)
    .with('imps/get', () => buildRPCResult(toImpRecord(imp)))
    .with('imps/sleep', () => {
      imp.state = 'sleeping';

      return buildRPCResult(toImpRecord(imp));
    })
    .with('imps/wake', () => {
      imp.state = 'running';

      return buildRPCResult(toImpRecord(imp));
    })
    .with('imps/update', () => {
      imp.httpPort = Number(input['httpPort']);

      return buildRPCResult(toImpRecord(imp));
    })
    .with('imps/setPolicy', () => {
      const policy = egressPolicySchema.parse(input['policy']);

      stub.egressModes.set(imp.name, policy.mode);

      return buildRPCResult(policy);
    })
    .with('imps/remove', () => {
      stub.imps.delete(imp.name);
      stub.egressModes.delete(imp.name);

      return buildRPCResult({});
    })
    .with('grants/listNames', () => buildRPCResult(imp.grants))
    .with('grants/add', () => {
      const secret = String(input['secret']);
      const filter = grantFilterSchema.safeParse(input['filter']);
      const host = stub.secretHosts.get(secret);

      const clash = imp.grants.find(
        (held) => held !== secret && host !== undefined && stub.secretHosts.get(held) === host,
      );

      // impd's message for a clash, from its broker service at the pinned release
      if (clash !== undefined) {
        return buildRPCError(
          409,
          'CONFLICT',
          `secret ${clash} already gives ${imp.name} a credential for ${host}`,
        );
      }

      if (!imp.grants.includes(secret)) {
        imp.grants.push(secret);
      }

      if (filter.success && filter.data.paths !== undefined) {
        stub.grantPaths.set(`${imp.name} ${secret}`, filter.data.paths);
      }

      return buildRPCResult({});
    })
    .with('grants/remove', () => {
      const secret = String(input['secret']);

      if (!imp.grants.includes(secret)) {
        return buildRPCError(404, 'NOT_FOUND', `${imp.name} holds no grant of ${secret}`);
      }

      imp.grants.splice(imp.grants.indexOf(secret), 1);
      stub.grantPaths.delete(`${imp.name} ${secret}`);

      return buildRPCResult({});
    })
    .with('exec/ticket', () => {
      const ticket = `stub-ticket.${crypto.randomUUID()}`;

      stub.tickets.set(ticket, imp.name);

      return buildRPCResult({ ticket, expiresAt: new Date(Date.now() + 30_000) });
    })
    .otherwise(
      () => new Response(`not impd: start-stub-impd.ts has no ${procedure}\n`, { status: 500 }),
    );
}

function buildRPCResult(output: unknown): Response {
  const meta: (string | number)[][] = [];
  const json = encodeRPCValue(output, [], meta);
  const body = meta.length === 0 ? { json } : { json, meta };

  return Response.json(body);
}

function encodeRPCValue(
  value: unknown,
  path: readonly (string | number)[],
  meta: (string | number)[][],
): unknown {
  if (value instanceof Date) {
    // oRPC 2's RPC serializer sends a Date as its ISO string, with its path in `meta` under the
    // type `date`
    meta.push(['date', ...path]);

    return value.toISOString();
  }

  if (Array.isArray(value)) {
    return value.map((each, index) => encodeRPCValue(each, [...path, index], meta));
  }

  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, each]) => [key, encodeRPCValue(each, [...path, key], meta)]),
    );
  }

  return value;
}

function toImpRecord(imp: StubImp) {
  return {
    id: `imp-${imp.name}`,
    name: imp.name,
    image: imp.image,
    state: imp.state,
    httpPort: imp.httpPort,
    createdAt: new Date(imp.createdAt),
    lastActiveAt: new Date(imp.lastActiveAt),
    ...(imp.lastRequestAt !== null && { lastRequestAt: new Date(imp.lastRequestAt) }),
  };
}

function buildCreateOperation(name: string, at: Date): StubOperation {
  return {
    id: crypto.randomUUID(),
    kind: 'imp.create',
    impId: `imp-${name}`,
    parentId: null,
    principal: null,
    retryKey: null,
    state: 'succeeded',
    currentStep: null,
    steps: [],
    result: null,
    error: null,
    cancelRequested: false,
    revision: 2,
    createdAt: at,
    startedAt: at,
    endedAt: at,
  };
}

const execMessageSchema = z.object({
  type: z.string(),
  name: z.string().optional(),
  argv: z.array(z.string()).optional(),
  require: z.array(z.string()).optional(),
});

function runStubCommand(
  stub: StubImpd,
  socket: ServerWebSocket<ExecSocketData>,
  raw: string | Buffer,
): void {
  const parsed: unknown = JSON.parse(String(raw));
  const result = execMessageSchema.safeParse(parsed);

  if (!result.success) {
    socket.send(
      JSON.stringify({ type: 'error', code: 'BAD_REQUEST', message: 'not an exec message' }),
    );

    socket.close();

    return;
  }

  const message = result.data;

  if (message.type !== 'start') {
    return;
  }

  const imp = stub.imps.get(message.name ?? '');

  // a ticket opens only the imp it was issued for
  if (socket.data.ticketImp !== null && socket.data.ticketImp !== message.name) {
    socket.send(
      JSON.stringify({ type: 'error', code: 'FORBIDDEN', message: 'the ticket opens another imp' }),
    );

    socket.close();

    return;
  }

  if (imp === undefined) {
    socket.send(
      JSON.stringify({ type: 'error', code: 'NOT_FOUND', message: `no imp named ${message.name}` }),
    );

    socket.close();

    return;
  }

  // an exec wakes a sleeping imp
  imp.state = 'running';

  const command = { imp: imp.name, argv: message.argv ?? [], require: message.require ?? [] };

  stub.commands.push(command);

  const answer = stub.answerCommand(command);

  socket.send(JSON.stringify({ type: 'started', pid: 4242 }));

  if (answer.stdout !== undefined) {
    socket.send(buildExecFrame(1, answer.stdout));
  }

  if (answer.stderr !== undefined) {
    socket.send(buildExecFrame(2, answer.stderr));
  }

  socket.send(
    JSON.stringify({
      type: 'exit',
      code: answer.code,
      signal: answer.code === null ? 'SIGKILL' : null,
    }),
  );

  socket.close();
}

function buildExecFrame(channel: 1 | 2, text: string): Uint8Array {
  const bytes = new TextEncoder().encode(text);
  const frame = new Uint8Array(bytes.byteLength + 1);

  // impd's binary frame is one channel byte, 1 for stdout or 2 for stderr, then the bytes
  frame[0] = channel;

  frame.set(bytes, 1);

  return frame;
}
