import { expect, test } from 'bun:test';
import { decodeNixieAnswer, encodeNixieRequest } from './encode-nixie-request.ts';

test('#encodeNixieRequest builds a sessions/enrol call as oRPC encodes it', async () => {
  const request = await encodeNixieRequest({
    url: 'https://nixie.test',
    token: null,
    procedure: 'sessions/enrol',
    input: {
      clientActionID: '0d7f5c1e-2b4a-4c8e-9f31-6a2d8b0e4c57',
      code: 'ABCD-2345',
      deviceName: 'deploy check',
      tokenDelivery: 'bearer',
    },
  });

  expect({
    method: request.method,
    url: request.url,
    headers: Object.fromEntries(request.headers),
    body: await request.text(),
  }).toStrictEqual({
    method: 'POST',
    url: 'https://nixie.test/rpc/sessions/enrol',
    headers: { 'content-type': 'application/json', 'x-nixie-client': 'deploy-check' },
    body: '{"json":{"clientActionID":"0d7f5c1e-2b4a-4c8e-9f31-6a2d8b0e4c57","code":"ABCD-2345","deviceName":"deploy check","tokenDelivery":"bearer"}}',
  });
});

test('#encodeNixieRequest builds a live/follow call with the session token', async () => {
  const request = await encodeNixieRequest({
    url: 'https://nixie.test',
    token: 'a7c3e9f1-token',
    procedure: 'live/follow',
    input: { afterSequence: 3, thread: 'conversation' },
  });

  expect({
    method: request.method,
    url: request.url,
    headers: Object.fromEntries(request.headers),
    body: await request.text(),
  }).toStrictEqual({
    method: 'POST',
    url: 'https://nixie.test/rpc/live/follow',
    headers: {
      authorization: 'Bearer a7c3e9f1-token',
      'content-type': 'application/json',
      'x-nixie-client': 'deploy-check',
    },
    body: '{"json":{"afterSequence":3,"thread":"conversation"}}',
  });
});

test('#encodeNixieRequest sends a call with no input without a body', async () => {
  const request = await encodeNixieRequest({
    url: 'https://nixie.test',
    token: null,
    procedure: 'sessions/list',
    input: undefined,
  });

  expect({
    method: request.method,
    url: request.url,
    headers: Object.fromEntries(request.headers),
    body: await request.text(),
  }).toStrictEqual({
    method: 'POST',
    url: 'https://nixie.test/rpc/sessions/list',
    headers: { 'x-nixie-client': 'deploy-check' },
    body: '',
  });
});

test('#encodeNixieRequest keeps the host of a base URL whose path starts with two slashes', async () => {
  const request = await encodeNixieRequest({
    url: 'https://nixie.test//proxy',
    token: 'a7c3e9f1-token',
    procedure: 'sessions/list',
    input: undefined,
  });

  expect(request.url).toBe('https://nixie.test//proxy/rpc/sessions/list');
});

test('#encodeNixieRequest keeps the path of a base URL that a proxy serves nixie under', async () => {
  const request = await encodeNixieRequest({
    url: 'http://127.0.0.1:41873/api/v1/namespaces/nixie/services/http:nixie:http/proxy',
    token: null,
    procedure: 'sessions/list',
    input: undefined,
  });

  expect(request.url).toBe(
    'http://127.0.0.1:41873/api/v1/namespaces/nixie/services/http:nixie:http/proxy/rpc/sessions/list',
  );
});

test('#encodeNixieRequest builds a request that the caller can stop', async () => {
  const stopping = new AbortController();

  stopping.abort();

  const request = await encodeNixieRequest({
    url: 'https://nixie.test',
    token: 'a7c3e9f1-token',
    procedure: 'live/follow',
    input: { afterSequence: 3, thread: 'conversation' },
    signal: stopping.signal,
  });

  expect(request.signal.aborted).toBeTrue();
});

test('#decodeNixieAnswer decodes the output of a successful answer, with the types its meta names', async () => {
  const answer = await decodeNixieAnswer(
    200,
    '{"json":{"sessionID":"6f1c2a9e-4d3b-4e8a-9c71-2b5d8e0f3a14","at":"2026-10-17T09:30:00.000Z"},"meta":[["date","at"]]}',
  );

  expect(answer).toStrictEqual({
    ok: true,
    output: {
      sessionID: '6f1c2a9e-4d3b-4e8a-9c71-2b5d8e0f3a14',
      at: new Date('2026-10-17T09:30:00.000Z'),
    },
  });
});

test('#decodeNixieAnswer reads the code of an error nixie defines', async () => {
  const answer = await decodeNixieAnswer(
    400,
    '{"json":{"defined":true,"code":"ENROLMENT_CODE_INVALID","message":"The enrolment code is unknown, used or lapsed"}}',
  );

  expect(answer).toStrictEqual({ ok: false, code: 'ENROLMENT_CODE_INVALID', isDefined: true });
});

test('#decodeNixieAnswer reads the 401 that nixie 0.158.0 answers a call without a session as its own UNAUTHORIZED', async () => {
  const answer = await decodeNixieAnswer(
    401,
    '{"json":{"defined":true,"code":"UNAUTHORIZED","message":"The device session is missing, lapsed or revoked"}}',
  );

  expect(answer).toStrictEqual({ ok: false, code: 'UNAUTHORIZED', isDefined: true });
});

test('#decodeNixieAnswer reports no code for an error body that is no RPC error', async () => {
  // the Status object that the Kubernetes API server answers a request it cannot authenticate with
  const answer = await decodeNixieAnswer(
    401,
    '{"kind":"Status","apiVersion":"v1","metadata":{},"status":"Failure","message":"Unauthorized","reason":"Unauthorized","code":401}',
  );

  expect(answer).toStrictEqual({ ok: false, code: null, isDefined: false });
});

test('#decodeNixieAnswer reports no code for an error body that is not JSON', async () => {
  const answer = await decodeNixieAnswer(502, '<html>bad gateway</html>');

  expect(answer).toStrictEqual({ ok: false, code: null, isDefined: false });
});

test('#decodeNixieAnswer reports no code for a successful body that is not in the RPC protocol', async () => {
  const answer = await decodeNixieAnswer(200, 'null');

  expect(answer).toStrictEqual({ ok: false, code: null, isDefined: false });
});
