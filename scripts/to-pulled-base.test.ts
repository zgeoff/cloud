import { expect, test } from 'bun:test';
import { toPulledBase } from './to-pulled-base.ts';

test('it pulls the base of the first FROM line', () => {
  expect(toPulledBase('ctx/Dockerfile', 'FROM example/base:1\nRUN true\n')).toStrictEqual({
    image: 'example/base:1',
  });
});

test('it refuses a Dockerfile with no FROM line', () => {
  expect(toPulledBase('ctx/Dockerfile', 'RUN true\n')).toStrictEqual({
    refusal: 'ctx/Dockerfile names no base image in a FROM line',
  });
});

test('it refuses a base for another platform, which the pull script does not pull', () => {
  expect(
    toPulledBase('ctx/Dockerfile', 'FROM --platform=linux/arm64 example/base:1\n'),
  ).toStrictEqual({
    refusal:
      "ctx/Dockerfile builds on its base for --platform=linux/arm64, which pull-image.sh does not pull; drop the flag to build on the daemon's own platform",
  });
});
