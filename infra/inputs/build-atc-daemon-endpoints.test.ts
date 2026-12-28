import { expect, test } from 'bun:test';
import { buildMockATCGatewayDaemon } from '../src/test-utils/build-mock-atc-gateway-daemon.ts';
import { buildATCDaemonEndpoints } from './build-atc-daemon-endpoints.ts';

test("it gives each of the gateway's daemons, by name, with its address and who acts on it", () => {
  const geoffcloud = buildMockATCGatewayDaemon({
    address: '100.69.47.33:8415',
    acts: 'agent',
  });

  const homePC = buildMockATCGatewayDaemon({
    address: '100.67.122.120:8415',
    acts: 'none',
  });

  expect(buildATCDaemonEndpoints({ daemons: { geoffcloud, 'home-pc': homePC } })).toStrictEqual([
    { name: 'geoffcloud', address: '100.69.47.33:8415', acts: 'agent' },
    { name: 'home-pc', address: '100.67.122.120:8415', acts: 'none' },
  ]);
});

test('it gives no daemons without the gateway', () => {
  expect(buildATCDaemonEndpoints(undefined)).toBeUndefined();
});
