import { expect, test } from 'bun:test';
import { findDockerfileBase } from './find-dockerfile-base.ts';

test('it finds the first FROM instruction after comments and other lines', () => {
  const dockerfile =
    '# syntax=docker/dockerfile:1\nARG X=1\nFROM example/base:1\nFROM example/other:2\n';

  expect(findDockerfileBase(dockerfile)).toStrictEqual({ image: 'example/base:1', platform: null });
});

test('it finds no base in a Dockerfile with no FROM instruction', () => {
  expect(findDockerfileBase('# FROM example/base:1\nRUN true\n')).toBeNull();
});
