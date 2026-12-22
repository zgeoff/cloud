import { expect, test } from 'bun:test';
import { updateEnv } from '@zgeoff/testing';
import { readRequiredEnv } from './read-required-env.ts';

test('it returns the value of a set variable', () => {
  updateEnv('CASE_IMAGE', 'case:test');

  expect(readRequiredEnv('CASE_IMAGE', 'run-case.sh')).toBe('case:test');
});

test('it fails on an unset variable and names the script to run', () => {
  updateEnv('CASE_IMAGE', undefined);

  expect(() => readRequiredEnv('CASE_IMAGE', 'run-case.sh')).toThrow(
    'CASE_IMAGE is unset: run this through run-case.sh',
  );
});

test('it fails on an empty variable', () => {
  updateEnv('CASE_IMAGE', '');

  expect(() => readRequiredEnv('CASE_IMAGE', 'run-case.sh')).toThrow(
    'CASE_IMAGE is unset: run this through run-case.sh',
  );
});
