import { expect, test } from 'bun:test';
import { parseAppliedRecord } from './parse-applied-record.ts';

test('it reads the commit and the images of the newest deployment', () => {
  const text = JSON.stringify([
    { sha: 'aaa', payload: { images: { files: 'f1' } } },
    { sha: 'bbb', payload: { images: { files: 'f0' } } },
  ]);

  expect(parseAppliedRecord(text)).toStrictEqual({ commit: 'aaa', images: { files: 'f1' } });
});

test('it returns undefined for no deployment', () => {
  expect(parseAppliedRecord('[]')).toBeUndefined();
});

test('it returns undefined for a deployment with no images', () => {
  expect(parseAppliedRecord('[{"sha":"aaa","payload":{}}]')).toBeUndefined();
});
