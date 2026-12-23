import { expect, test } from 'bun:test';
import { renameImpzArgs } from './rename-impz-args.ts';

test.each([
  [['info', '--json'], ['info']],
  [['ls', '--json'], ['list']],
  [
    ['new', 'fetch-check-1a2b3c4d', '--memory', '192'],
    ['create', 'fetch-check-1a2b3c4d', '--memory', '192'],
  ],
  [
    ['rm', 'fetch-check-1a2b3c4d'],
    ['remove', 'fetch-check-1a2b3c4d'],
  ],
  [
    ['image', 'ls', '--json'],
    ['images', 'list'],
  ],
  [
    ['image', 'rm', 'agent-abc1234'],
    ['images', 'remove', 'agent-abc1234'],
  ],
  [
    ['image', 'pin', 'agent-abc1234'],
    ['images', 'pin', 'agent-abc1234'],
  ],
  [
    ['secret', 'ls', '--json'],
    ['secrets', 'list'],
  ],
  [
    ['secret', 'add', 'glm', '--kind', 'custom', '--json'],
    ['secrets', 'add', 'glm', '--kind', 'custom'],
  ],
  [
    ['token', 'ls', '--json'],
    ['tokens', 'list'],
  ],
  [
    ['token', 'new', 'atc-cloud', '--scope', 'manage'],
    ['tokens', 'create', 'atc-cloud', '--scope', 'manage'],
  ],
  [
    ['token', 'set', 'atc-cloud', '--grantable', 'glm'],
    ['tokens', 'update', 'atc-cloud', '--grantable', 'glm'],
  ],
  [
    ['token', 'rm', 'atc-cloud'],
    ['tokens', 'remove', 'atc-cloud'],
  ],
  [
    ['token', 'whoami', '--json'],
    ['tokens', 'whoami'],
  ],
  [['image'], ['images']],
])('it turns %j into %j', (args, renamed) => {
  expect(renameImpzArgs(args)).toStrictEqual(renamed);
});
