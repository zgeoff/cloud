import { expect, test } from 'bun:test';
import { requireVariable } from './require-variable.ts';

test('it returns a set value as given', () => {
  expect(
    requireVariable({ EXAMPLE_KEY: 'example-value\n' }, 'EXAMPLE_KEY', 'the example needs it'),
  ).toBe('example-value\n');
});

test('it throws naming the variable and the need when the variable is unset', () => {
  expect(() => requireVariable({}, 'EXAMPLE_KEY', 'the example needs it')).toThrowWithMessage(
    Error,
    'EXAMPLE_KEY is unset; the example needs it',
  );
});

test('it throws without echoing it when the value holds only whitespace', () => {
  expect(() =>
    requireVariable({ EXAMPLE_KEY: ' \t\n' }, 'EXAMPLE_KEY', 'the example needs it'),
  ).toThrowWithMessage(Error, 'EXAMPLE_KEY is blank; the example needs it');
});
