import { expect, test } from 'bun:test';
import { all, output } from '@pulumi/pulumi';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { buildImpdTrustDocuments } from './build-impd-trust-documents.ts';

test("it holds impd's document under geoffcloud.json beside the folder's other documents", async () => {
  const data = buildImpdTrustDocuments(
    { 'orchard-pc.json': '{"issuer":"orchard-pc"}' },
    output('{"issuer":"geoffcloud"}'),
  );

  const resolved = await resolveOutput(all(data));

  expect(resolved).toStrictEqual({
    'geoffcloud.json': '{"issuer":"geoffcloud"}',
    'orchard-pc.json': '{"issuer":"orchard-pc"}',
  });
});

test("it takes impd's document over a file of the same name in the folder", async () => {
  const data = buildImpdTrustDocuments(
    { 'geoffcloud.json': '{"issuer":"stale"}' },
    output('{"issuer":"geoffcloud"}'),
  );

  const resolved = await resolveOutput(all(data));

  expect(resolved).toStrictEqual({ 'geoffcloud.json': '{"issuer":"geoffcloud"}' });
});
