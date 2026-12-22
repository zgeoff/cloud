import { expect, test } from 'bun:test';
import { createRunID } from './create-run-id.ts';

test('it creates eight hex digits that differ on each call', () => {
  const first = createRunID();
  const second = createRunID();

  expect(first).toSatisfy((id: string) => /^[0-9a-f]{8}$/u.test(id));
  expect(second).not.toBe(first);
});
