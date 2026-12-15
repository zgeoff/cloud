import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { requireImpdTrustDocument } from './require-impd-trust-document.ts';

test('it fails naming stack config impd and the workload while impd is off', () => {
  expect(() => requireImpdTrustDocument('boxxy', undefined)).toThrow(
    'stack config "impd" must be true while boxxy deploys',
  );
});

test("it returns impd's document while impd is on", () => {
  const document = output('{}');

  expect(requireImpdTrustDocument('pepys', document)).toBe(document);
});
