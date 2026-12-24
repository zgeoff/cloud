import { expect, test } from 'bun:test';
import { buildMockSwitchCalls } from './build-mock-switch-calls.ts';

test('it builds the ssh and docker calls for the host, the home and the image it is given', () => {
  const calls = buildMockSwitchCalls({ host: 'root@other.test', home: '/h', nixImage: 'nix:1' });

  expect([
    calls.build[11],
    calls.resolve,
    calls.copy.slice(5, 7),
    calls.copy[10],
    calls.copy.at(-2),
    calls.access,
  ]).toStrictEqual([
    'nix:1',
    [['getent', 'ahostsv4', 'other.test']],
    ['--add-host', 'other.test:100.64.0.2'],
    '/h/.ssh/known_hosts:/root/.ssh/known_hosts:ro',
    'ssh://root@other.test',
    ['ssh', '-o', 'BatchMode=yes', 'root@other.test', 'true'],
  ]);
});

test('it looks up no name and adds no host for an IPv4 address with a port', () => {
  const calls = buildMockSwitchCalls({
    host: 'ssh://root@127.0.0.1:1',
    home: '/h',
    nixImage: 'nix:1',
  });

  expect([calls.resolve, calls.copy.slice(0, 7)]).toStrictEqual([
    [],
    ['docker', 'run', '--rm', '--network', 'host', '-v', 'geoffcloud-nix-store:/nix'],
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
