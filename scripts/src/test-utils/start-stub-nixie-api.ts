import { onTestFinished } from 'bun:test';
import { systemClock } from '@zgeoff/std';
import { HttpResponse, http } from 'msw';
import { findJSONField } from '../../find-json-field.ts';
import { buildStubNixieRecord } from './build-stub-nixie-record.ts';
import { network } from './network.ts';
import type { StubStream } from './start-stub-nixie-stream.ts';
import { startStubNixieStream } from './start-stub-nixie-stream.ts';

interface StubPause {
  readonly cause: 'owner' | 'restore' | 'spending';
  readonly since: string;
}

export interface StubNixieAPIOptions {
  readonly url: string;

  // the codes enrol accepts, each once
  readonly enrolCodes: readonly string[];

  readonly sequences: readonly number[];
  readonly keepaliveMs: number | null;
  readonly closeAfterMs: number | null;

  // what nixie/read answers as paused, null for a running nixie
  readonly paused?: StubPause | null;
}

export interface StubNixieAPI {
  readonly sessions: readonly { readonly sessionID: string; readonly revoked: boolean }[];

  readonly calls: readonly string[];
  readonly waitForStream: () => Promise<void>;

  readonly appendRecord: () => void;
  readonly publishChanged: (topics: readonly string[]) => void;

  readonly createSession: () => string;
}

interface StubState {
  readonly options: StubNixieAPIOptions;
  readonly codes: Set<string>;
  readonly sessions: { readonly sessionID: string; readonly token: string; revoked: boolean }[];
  readonly sequences: number[];
  readonly calls: string[];
  readonly streams: StubStream[];
  readonly opened: PromiseWithResolvers<void>;
}

export function startStubNixieAPI(options: StubNixieAPIOptions): StubNixieAPI {
  const state: StubState = {
    options,
    codes: new Set(options.enrolCodes),
    sessions: [],
    sequences: [...options.sequences],
    calls: [],
    streams: [],
    opened: Promise.withResolvers<void>(),
  };

  onTestFinished(() => {
    for (const stream of state.streams) {
      stream.stop();
    }
  });

  network.use(...declareRoutes(state));

  return {
    get sessions() {
      return state.sessions.map((row) => ({ sessionID: row.sessionID, revoked: row.revoked }));
    },
    calls: state.calls,
    waitForStream: () => state.opened.promise,
    appendRecord: () => {
      createRecord(state);
    },
    publishChanged: (topics) => {
      for (const stream of state.streams) {
        stream.sendChanged(topics);
      }
    },
    createSession: () => createSessionRow(state).token,
  };
}

function declareRoutes(state: StubState) {
  return [
    makeRoute(state, 'sessions/enrol', (_request, input) => createSession(state, input)),
    makeRoute(state, 'sessions/revoke', (_request, input) => updateRevoked(state, input)),
    makeRoute(state, 'nixie/read', () => buildNixieResponse(state)),
    makeRoute(state, 'sessions/list', (request) => buildSessionsResponse(state, request)),
    makeRoute(state, 'conversation/read', (_request, input) => buildReadResponse(state, input)),
    makeRoute(state, 'live/follow', (request, input) => startFollow(state, { request, input })),
  ];
}

type Input = (key: string) => unknown;

function makeRoute(
  state: StubState,
  procedure: string,
  answer: (request: Request, input: Input) => Response,
) {
  const base = state.options.url.endsWith('/') ? state.options.url : `${state.options.url}/`;

  const href = new URL(`rpc/${procedure}`, base).href;

  // MSW reads a colon in a path as a parameter, and a service proxy's path holds colons
  const route = new RegExp(`^${RegExp.escape(href)}$`, 'u');

  return http.post(route, async (info) => {
    state.calls.push(procedure);

    // nixie's API refuses a call without the client header before any procedure runs
    if ((info.request.headers.get('x-nixie-client') ?? '') === '') {
      return new HttpResponse('the client header is missing', { status: 403 });
    }

    // oRPC 2 sends no body for an undefined input
    const text = await info.request.text();

    const body: unknown = text === '' ? undefined : JSON.parse(text);

    // every procedure but enrol needs a live session
    if (procedure !== 'sessions/enrol' && findSession(state, info.request) === undefined) {
      return buildError(401, 'UNAUTHORIZED', 'The device session is missing, lapsed or revoked');
    }

    return answer(info.request, (key) => findJSONField(findJSONField(body, 'json'), key));
  });
}

function findSession(state: StubState, request: Request) {
  const match = /^Bearer (?<token>\S+)$/u.exec(request.headers.get('authorization') ?? '');

  return state.sessions.find((row) => row.token === match?.groups?.['token'] && !row.revoked);
}

function buildError(status: number, code: string, message: string): Response {
  // a defined error in the RPC protocol of @orpc/server 2.0.0-beta.52, which carries the status
  // only in the HTTP status
  return HttpResponse.json({ json: { defined: true, code, message } }, { status });
}

function createSession(state: StubState, input: Input): Response {
  if (input('tokenDelivery') !== 'bearer' || !state.codes.delete(String(input('code')))) {
    return buildError(
      400,
      'ENROLMENT_CODE_INVALID',
      'The enrolment code is unknown, used or lapsed',
    );
  }

  const session = createSessionRow(state);

  return HttpResponse.json({ json: { sessionID: session.sessionID, token: session.token } });
}

function createSessionRow(state: StubState) {
  const session = { sessionID: crypto.randomUUID(), token: crypto.randomUUID(), revoked: false };

  state.sessions.push(session);

  return session;
}

function updateRevoked(state: StubState, input: Input): Response {
  const session = state.sessions.find((row) => row.sessionID === input('sessionID'));

  if (session === undefined) {
    return buildError(404, 'SESSION_NOT_FOUND', 'No session has this ID');
  }

  session.revoked = true;

  return HttpResponse.json({
    json: { revokedAt: new Date().toISOString() },
    meta: [['date', 'revokedAt']],
  });
}

function buildNixieResponse(state: StubState): Response {
  const paused = state.options.paused ?? null;

  return HttpResponse.json({
    json: { paused },
    meta: paused === null ? [] : [['date', 'paused', 'since']],
  });
}

function buildSessionsResponse(state: StubState, request: Request): Response {
  const current = findSession(state, request);
  const live = state.sessions.filter((row) => !row.revoked);

  return HttpResponse.json({
    json: {
      sessions: live.map((row) => ({
        createdAt: '2026-10-17T09:30:00.000Z',
        current: row === current,
        deviceName: 'deploy check',
        lastUsedAt: '2026-10-17T09:30:00.000Z',
        sessionID: row.sessionID,
      })),
    },
    meta: live.flatMap((_row, index) => [
      ['date', 'sessions', index, 'createdAt'],
      ['date', 'sessions', index, 'lastUsedAt'],
    ]),
  });
}

function buildReadResponse(state: StubState, input: Input): Response {
  const beforeSequence = input('beforeSequence');
  const pageLimit = input('limit');
  const before = typeof beforeSequence === 'number' ? beforeSequence : Infinity;
  const limit = typeof pageLimit === 'number' ? pageLimit : 50;
  const earlier = state.sequences.filter((sequence) => sequence < before);
  const page = earlier.slice(-limit);

  return HttpResponse.json({
    json: {
      hasEarlier: earlier.length > page.length,
      readAtSequence: state.sequences.at(-1) ?? 0,
      records: page.map((sequence) => buildStubNixieRecord(sequence)),
    },
    meta: page.map((_sequence, index) => ['date', 'records', index, 'recordedAt']),
  });
}

interface FollowCall {
  readonly request: Request;
  readonly input: Input;
}

function startFollow(state: StubState, call: FollowCall): Response {
  const stream = startStubNixieStream({
    clock: systemClock,
    keepaliveMs: state.options.keepaliveMs,
    closeAfterMs: state.options.closeAfterMs,
    signal: call.request.signal,
  });

  state.streams.push(stream);

  // nixie's page form sends opened first, then the thread's records after the sequence
  stream.sendOpened();

  for (const sequence of state.sequences.filter(
    (row) => row > Number(call.input('afterSequence')),
  )) {
    stream.sendRecord(sequence);
  }

  state.opened.resolve();

  return new HttpResponse(stream.body, { headers: { 'content-type': 'text/event-stream' } });
}

function createRecord(state: StubState): void {
  const sequence = (state.sequences.at(-1) ?? 0) + 1;

  state.sequences.push(sequence);

  for (const stream of state.streams) {
    stream.sendRecord(sequence);
  }
}
