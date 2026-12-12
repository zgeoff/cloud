import { expect, test } from 'bun:test';
import { buildEvaluatorCommandPrefix } from './build-evaluator-command-prefix.ts';

test('it binds the system libraries, the runtime and the install read-only, with a fresh /proc', () => {
  const prefix = buildEvaluatorCommandPrefix('/opt/kettle');

  expect(
    prefix({ runtime: '/usr/local/bin/bun', entry: '/opt/kettle/run-evaluator.ts' }),
  ).toStrictEqual([
    'bwrap',
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    '--ro-bind',
    '/usr',
    '/usr',
    '--symlink',
    'usr/lib',
    '/lib',
    '--symlink',
    'usr/lib64',
    '/lib64',
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    '--tmpfs',
    '/tmp',
    '--ro-bind',
    '/usr/local/bin/bun',
    '/usr/local/bin/bun',
    '--ro-bind',
    '/opt/kettle',
    '/opt/kettle',
  ]);
});
