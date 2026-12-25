import { expect, test } from 'bun:test';
import { toPipedStdinArgv } from '../../to-piped-stdin-argv.ts';
import { readPipedArgv } from './read-piped-argv.ts';

test('it reads the command of a call that pipes its stdin', () => {
  expect(readPipedArgv(toPipedStdinArgv(['op', 'item', 'create', '-']))).toStrictEqual({
    argv: ['op', 'item', 'create', '-'],
    piped: true,
  });
});

test('it reads any other call as it is', () => {
  expect(readPipedArgv(['bash', '-c', 'echo'])).toStrictEqual({
    argv: ['bash', '-c', 'echo'],
    piped: false,
  });
});
