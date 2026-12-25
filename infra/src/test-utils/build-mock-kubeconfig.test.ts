import { expect, test } from 'bun:test';
import { buildMockKubeconfig } from './build-mock-kubeconfig.ts';

test('it builds a kubeconfig whose current context names the server', () => {
  expect(JSON.parse(buildMockKubeconfig('https://localhost:1'))).toStrictEqual({
    apiVersion: 'v1',
    kind: 'Config',
    clusters: [{ name: 'default', cluster: { server: 'https://localhost:1' } }],
    contexts: [{ name: 'default', context: { cluster: 'default', user: 'default' } }],
    'current-context': 'default',
    users: [{ name: 'default', user: { token: 'kubeconfig-for-tests' } }],
  });
});
