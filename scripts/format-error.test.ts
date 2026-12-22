import { expect, test } from 'bun:test';
import { formatError } from './format-error.ts';

test('it gives the message of an error', () => {
  expect(formatError(new Error('the door is shut'))).toBe('the door is shut');
});

test('it gives a thrown value that is no error as text', () => {
  expect(formatError(404)).toBe('404');
});
