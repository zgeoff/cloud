import { buildStubNixieRecord } from './build-stub-nixie-record.ts';

export interface StubStreamOptions {
  // how long the stream idles after its last event before it sends a keepalive, as oRPC does; null
  // sends only the one at the open
  readonly keepaliveMs: number | null;

  // closes the stream this long after it opens; null keeps it open until the client leaves
  readonly closeAfterMs: number | null;

  // the client's abort, which ends the stream as nixie's does
  readonly signal: AbortSignal;
}

export interface StubStream {
  readonly body: ReadableStream<Uint8Array>;
  readonly sendOpened: () => void;
  readonly sendRecord: (sequence: number) => void;
  readonly sendChanged: (topics: readonly string[]) => void;
  readonly stop: () => void;
}

interface StreamState {
  controller: ReadableStreamDefaultController<Uint8Array> | null;
  readonly timers: ReturnType<typeof setTimeout>[];
  readonly keepaliveMs: number | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  readonly encoder: TextEncoder;
}

export function startStubNixieStream(options: StubStreamOptions): StubStream {
  const state: StreamState = {
    controller: null,
    timers: [],
    keepaliveMs: options.keepaliveMs,
    idleTimer: null,
    encoder: new TextEncoder(),
  };

  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      state.controller = controller;

      // oRPC 2.0.0-beta.52 writes an empty comment at the open and at each keepalive
      sendText(state, ': \n\n');
    },
    cancel: () => {
      stopStream(state);
    },
  });

  if (options.closeAfterMs !== null) {
    state.timers.push(
      setTimeout(() => {
        stopStream(state);
      }, options.closeAfterMs),
    );
  }

  options.signal.addEventListener('abort', () => {
    stopStream(state);
  });

  return {
    body,
    sendOpened: () => {
      sendText(state, renderLiveEvent({ json: { kind: 'opened' } }));
    },
    sendRecord: (sequence) => {
      sendText(state, renderRecordEvent(sequence));
    },
    sendChanged: (topics) => {
      sendText(state, renderLiveEvent({ json: { kind: 'changed', topics } }));
    },
    stop: () => {
      stopStream(state);
    },
  };
}

function sendText(state: StreamState, text: string): void {
  if (state.controller === null) {
    return;
  }

  state.controller.enqueue(state.encoder.encode(text));

  if (state.idleTimer !== null) {
    clearTimeout(state.idleTimer);
  }

  // each event, a keepalive too, restarts the idle wait
  if (state.keepaliveMs !== null) {
    state.idleTimer = setTimeout(() => {
      sendText(state, ': \n\n');
    }, state.keepaliveMs);
  }
}

function stopStream(state: StreamState): void {
  for (const timer of state.timers) {
    clearTimeout(timer);
  }

  if (state.idleTimer !== null) {
    clearTimeout(state.idleTimer);
  }

  const open = state.controller;

  state.controller = null;

  try {
    open?.close();
  } catch {
    // the client cancelled the stream first
  }
}

function renderLiveEvent(event: unknown): string {
  // an event with no record carries no id, so a reconnect cannot resume from it
  return `event: message\ndata: ${JSON.stringify(event)}\n\n`;
}

function renderRecordEvent(sequence: number): string {
  const record = buildStubNixieRecord(sequence);

  const data = JSON.stringify({
    json: { kind: 'record', record },
    meta: [['date', 'record', 'recordedAt']],
  });

  // oRPC 2.0.0-beta.52's server-sent event: the record's sequence as its id, the event as
  // {json, meta}
  return `event: message\nid: ${sequence}\ndata: ${data}\n\n`;
}
