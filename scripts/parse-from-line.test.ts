import { expect, test } from 'bun:test';
import { parseFromLine } from './parse-from-line.ts';

test.each([
  ['FROM example/base:1@sha256:0a1b', { image: 'example/base:1@sha256:0a1b', platform: null }],
  ['  from example/base:1 AS build', { image: 'example/base:1', platform: null }],
  ['FROM "example/base:1"', { image: 'example/base:1', platform: null }],
  [
    'FROM --platform=linux/amd64 example/base:1',
    { image: 'example/base:1', platform: 'linux/amd64' },
  ],
])('it reads the image and platform of %j', (line, expected) => {
  expect(parseFromLine(line)).toStrictEqual(expected);
});

test.each(['RUN true', '# FROM example/base:1', 'image: example/base:1', 'FROM'])(
  'it reads no FROM instruction from %j',
  (line) => {
    expect(parseFromLine(line)).toBeNull();
  },
);
