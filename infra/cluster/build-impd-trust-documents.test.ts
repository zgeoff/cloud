import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { buildImpdTrustDocuments } from './build-impd-trust-documents.ts';

test("it holds impd's document under geoffcloud.json beside the folder's other documents", async () => {
  const data = buildImpdTrustDocuments(
    { 'orchard-pc.json': '{"issuer":"orchard-pc"}' },
    output('{"issuer":"geoffcloud"}'),
  );

  expect(Object.keys(data).toSorted()).toStrictEqual(['geoffcloud.json', 'orchard-pc.json']);
  expect(data['orchard-pc.json']).toBe('{"issuer":"orchard-pc"}');

  const document = await resolveOutput(output(data['geoffcloud.json']));

  expect(document).toBe('{"issuer":"geoffcloud"}');
});

test("it takes impd's document over a file of the same name in the folder", async () => {
  const data = buildImpdTrustDocuments(
    { 'geoffcloud.json': '{"issuer":"stale"}' },
    output('{"issuer":"geoffcloud"}'),
  );

  const document = await resolveOutput(output(data['geoffcloud.json']));

  expect(document).toBe('{"issuer":"geoffcloud"}');
});
