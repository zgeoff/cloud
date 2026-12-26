import { buildMockImpSecret } from './build-mock-imp-secret.ts';

export function buildMockATCProfileSecrets(): Record<string, unknown>[] {
  // the names are fixed, since the installer's preflight and impd's mint look them up by name
  return [
    {
      ...buildMockImpSecret({
        name: 'claude-setup-token',
        rules: [{ host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' }],
      }),
    },
    {
      ...buildMockImpSecret({
        name: 'github-imp-agents',
        rules: [
          { host: 'github.com', header: 'authorization', scheme: 'basic' },
          { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
        ],
      }),
    },
    {
      ...buildMockImpSecret({
        name: 'linear-imp-agents',
        rules: [{ host: 'mcp.linear.app', header: 'authorization', scheme: 'bearer' }],
      }),
    },
    {
      ...buildMockImpSecret({
        name: 'op-connect',
        rules: [{ host: 'op-connect.imp.internal', header: 'authorization', scheme: 'bearer' }],
      }),
    },
    {
      ...buildMockImpSecret({
        name: 'pepys-telemetry',
        rules: [{ host: 'pepys.imp.internal', header: 'authorization', scheme: 'bearer' }],
      }),
    },

    // impd binds a github-app secret with its github preset's rules and env (impz
    // packages/daemon/src/network/broker/secrets/build-stored-binding.ts)
    {
      ...buildMockImpSecret({
        name: 'gh-read',
        kind: 'github-app',
        rules: [
          { host: 'github.com', header: 'authorization', scheme: 'basic', user: 'x-access-token' },
          { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
          { host: 'uploads.github.com', header: 'authorization', scheme: 'bearer' },
        ],
        env: ['GH_TOKEN', 'GITHUB_TOKEN'],
      }),
    },
    {
      ...buildMockImpSecret({
        name: 'gh-build',
        kind: 'github-app',
        rules: [
          { host: 'github.com', header: 'authorization', scheme: 'basic', user: 'x-access-token' },
          { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
          { host: 'uploads.github.com', header: 'authorization', scheme: 'bearer' },
        ],
        env: ['GH_TOKEN', 'GITHUB_TOKEN'],
      }),
    },
    {
      ...buildMockImpSecret({
        name: 'codex-chatgpt',
        kind: 'oauth',
        rules: [{ host: 'chatgpt.com', header: 'authorization', scheme: 'bearer' }],
      }),
    },
    {
      ...buildMockImpSecret({
        name: 'files-upload',
        rules: [{ host: 'files.geoff.cloud', header: 'authorization', scheme: 'bearer' }],
      }),
    },
    {
      ...buildMockImpSecret({
        name: 'stickybeak',
        rules: [{ host: 'stickybeak.imp.internal', header: 'authorization', scheme: 'bearer' }],
      }),
    },
  ];
}
