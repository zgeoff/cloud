import { expect, test } from 'bun:test';
import { buildMockSwitchCalls } from './build-mock-switch-calls.ts';

test('it builds the ssh and docker calls for the host, the home and the image it is given', () => {
  const calls = buildMockSwitchCalls({
    host: 'root@other.test',
    hostEntry: 'other.test:100.64.0.10',
    home: '/h',
    nixImage: 'nix:1',
  });

  expect([
    calls.build[11],
    calls.copy[6],
    calls.copy[10],
    calls.copy.at(-2),
    calls.access,
  ]).toStrictEqual([
    'nix:1',
    'other.test:100.64.0.10',
    '/h/.ssh/known_hosts:/root/.ssh/known_hosts:ro',
    'ssh://root@other.test',
    ['ssh', '-o', 'BatchMode=yes', 'root@other.test', 'true'],
  ]);
});

test('it quotes an activation with no expected commit as printf %q quotes an empty value', () => {
  const calls = buildMockSwitchCalls({ host: 'root@geoffcloud', home: '/h', nixImage: 'nix:1' });

  expect(calls.activation('abc').at(-1)).toContain(
    `activate-system ${calls.built} abc '' ; status=$?;`,
  );
});

test('it names the copy of the database for the short commit', () => {
  const calls = buildMockSwitchCalls({ host: 'root@geoffcloud', home: '/h', nixImage: 'nix:1' });

  expect(calls.copyDatabase('0123456789abcdef').at(-1)).toBe('copy-impd-db-host pre-0123456');
});

test("it names the copy of impd's database last in the activation of a switch that took one", () => {
  const calls = buildMockSwitchCalls({ host: 'root@geoffcloud', home: '/h', nixImage: 'nix:1' });

  expect(calls.activation('abc', 'def', '/root/imp-db-backups/pre-abc').at(-1)).toContain(
    `activate-system ${calls.built} abc def /root/imp-db-backups/pre-abc ; status=$?;`,
  );
});

test('it names the failed system and commit in a rollback', () => {
  const calls = buildMockSwitchCalls({ host: 'root@geoffcloud', home: '/h', nixImage: 'nix:1' });

  expect(calls.rollback('abc').at(-1)).toContain(
    `activate-system --roll-back ${calls.built} abc ; status=$?;`,
  );
});
