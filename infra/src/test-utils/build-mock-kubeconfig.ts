// The kubeconfig that k3s writes, with a made-up token, for the API at the server's URL.
export function buildMockKubeconfig(server: string): string {
  return JSON.stringify({
    apiVersion: 'v1',
    kind: 'Config',
    clusters: [{ name: 'default', cluster: { server } }],
    contexts: [{ name: 'default', context: { cluster: 'default', user: 'default' } }],
    'current-context': 'default',
    users: [{ name: 'default', user: { token: 'kubeconfig-for-tests' } }],
  });
}
