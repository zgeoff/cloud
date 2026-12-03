import { findJSONField } from './find-json-field.ts';
import { encodeNixieRequest } from './nixie-api/encode-nixie-request.ts';
import type { RPCResult } from './send-nixie-rpc.ts';

export interface StreamHold {
  readonly url: string;
  readonly token: string;

  readonly afterSequence: number;
  readonly holdMs: number;
}

export interface StreamReport {
  readonly openMs: number;
  readonly keepalives: number;

  // every keepalive, record and change, plus the opened event: any of them shows the stream alive
  readonly events: number;

  // the longest wait with no event of any kind, from the start, between events and to the hold's end
  readonly longestGapMs: number;

  // whether the stream's first event was the opened event that says it listens for commits
  readonly opened: boolean;
  readonly records: number;
  readonly changes: number;

  readonly end: 'held' | 'closed' | `failed: ${string}`;
}

export async function readNixieStream(
  hold: Readonly<StreamHold>,
): Promise<RPCResult<StreamReport>> {
  const stopping = new AbortController();

  // the wait for headers has its own deadline, so the hold below watches a full hold of open stream
  const headerTimer = setTimeout(() => {
    stopping.abort();
  }, hold.holdMs);

  const opened = await startStream(hold, stopping.signal);

  clearTimeout(headerTimer);

  if (!opened.ok) {
    return opened;
  }

  const timer = setTimeout(() => {
    stopping.abort();
  }, hold.holdMs);

  const report = await readEvents(opened.value, {
    openedAt: performance.now(),
    buffer: '',
    eventTimes: [],
    keepalives: 0,
    opened: false,
    records: 0,
    changes: 0,
  });

  clearTimeout(timer);

  return { ok: true, value: report };
}

// The hold's stop ends a read, so an end after the stop is a stream that stayed open.
interface StreamSource {
  readonly next: () => Promise<{ readonly done: boolean; readonly value?: string | undefined }>;
  readonly cancel: () => Promise<void>;
  readonly isHeld: () => boolean;
}

async function startStream(
  hold: Readonly<StreamHold>,
  stopping: AbortSignal,
): Promise<RPCResult<StreamSource>> {
  // the request goes through the adapter, and the body is read here, because the check counts the
  // keepalive comments that oRPC's own stream reader drops
  const request = await encodeNixieRequest({
    url: hold.url,
    token: hold.token,
    procedure: 'live/follow',
    input: { afterSequence: hold.afterSequence, thread: 'conversation' },
    signal: stopping,
  });

  const response = await fetch(request).catch((error: unknown) => {
    const cause = stopping.aborted
      ? `never opened: no response within ${hold.holdMs} ms`
      : `failed: ${String(error)}`;

    return new Error(`live/follow ${cause}`);
  });

  if (response instanceof Error) {
    return { ok: false, error: response.message };
  }

  const type = response.headers.get('content-type') ?? '';

  if (!response.ok || !type.startsWith('text/event-stream') || response.body === null) {
    await response.body?.cancel();

    return { ok: false, error: `live/follow answered ${response.status} ${type}`.trim() };
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();

  return {
    ok: true,
    value: {
      next: () => reader.read(),
      cancel: () => reader.cancel(),
      isHeld: () => stopping.aborted,
    },
  };
}

interface Tally {
  readonly openedAt: number;

  readonly buffer: string;

  readonly eventTimes: readonly number[];
  readonly keepalives: number;
  readonly opened: boolean;
  readonly records: number;
  readonly changes: number;
}

async function readEvents(source: StreamSource, tally: Tally): Promise<StreamReport> {
  const chunk = await source.next().catch((error: unknown) => ({ failed: String(error) }));

  if ('failed' in chunk || chunk.done) {
    const cause: StreamReport['end'] = 'failed' in chunk ? `failed: ${chunk.failed}` : 'closed';
    const end = source.isHeld() ? 'held' : cause;

    return buildReport(tally, end);
  }

  const step = countChunk(tally, chunk.value ?? '');

  if (step.failure === null) {
    return readEvents(source, step.tally);
  }

  await source.cancel();

  return buildReport(step.tally, `failed: ${step.failure}`);
}

function buildReport(tally: Tally, end: StreamReport['end']): StreamReport {
  const openMs = performance.now() - tally.openedAt;
  const times = [0, ...tally.eventTimes, openMs];

  return {
    openMs,
    keepalives: tally.keepalives,
    events: tally.eventTimes.length,
    longestGapMs: Math.max(...times.slice(1).map((time, index) => time - (times[index] ?? 0))),
    opened: tally.opened,
    records: tally.records,
    changes: tally.changes,
    end,
  };
}

interface TallyStep {
  readonly tally: Tally;

  readonly failure: string | null;
}

function countChunk(tally: Tally, text: string): TallyStep {
  // an SSE event block ends at a blank line
  const blocks = (tally.buffer + text).split('\n\n');
  const buffer = blocks.pop() ?? '';

  return blocks.reduce<TallyStep>(
    (step, block) => (step.failure === null ? countEvent(stampEvent(step.tally), block) : step),
    { tally: { ...tally, buffer }, failure: null },
  );
}

function countEvent(tally: Tally, block: string): TallyStep {
  const lines = block.split('\n').filter((line) => line !== '');

  // oRPC sends a keepalive as an SSE comment, and each live event as a `message` event
  if (lines.length > 0 && lines.every((line) => line.startsWith(':'))) {
    return { tally: { ...tally, keepalives: tally.keepalives + 1 }, failure: null };
  }

  const event = readField(lines, 'event');

  if (event !== 'message') {
    const name = event === undefined ? 'an event with no name' : `a ${event} event`;

    return { tally, failure: `the stream sent ${name}` };
  }

  return countLiveEvent(tally, readLiveKind(lines));
}

function readField(lines: readonly string[], name: string): string | undefined {
  return lines
    .find((line) => line.startsWith(`${name}:`))
    ?.slice(name.length + 1)
    .trim();
}

function countLiveEvent(tally: Tally, kind: string | undefined): TallyStep {
  // nixie sends opened once, first, when the stream listens for commits
  if (kind === 'opened' && !tally.opened && tally.records === 0 && tally.changes === 0) {
    return { tally: { ...tally, opened: true }, failure: null };
  }

  if (kind === 'opened') {
    return { tally, failure: 'the stream sent opened after another event' };
  }

  if (!tally.opened) {
    return { tally, failure: `the stream sent ${formatKind(kind)} before opened` };
  }

  if (kind === 'record') {
    return { tally: { ...tally, records: tally.records + 1 }, failure: null };
  }

  if (kind === 'changed') {
    return { tally: { ...tally, changes: tally.changes + 1 }, failure: null };
  }

  return { tally, failure: `the stream sent ${formatKind(kind)}` };
}

function formatKind(kind: string | undefined): string {
  return kind === undefined ? 'an event with no kind' : `a ${kind} event`;
}

function readLiveKind(lines: readonly string[]): string | undefined {
  // an SSE event's data lines join with newlines, and oRPC writes the event as {json, meta}
  const data = lines
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).replace(/^ /u, ''))
    .join('\n');

  try {
    const parsed: unknown = JSON.parse(data);
    const kind = findJSONField(findJSONField(parsed, 'json'), 'kind');

    return typeof kind === 'string' ? kind : undefined;
  } catch {
    // data that is not JSON names no kind, which fails the check
    return undefined;
  }
}

function stampEvent(tally: Tally): Tally {
  return { ...tally, eventTimes: [...tally.eventTimes, performance.now() - tally.openedAt] };
}
