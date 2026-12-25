import { expect, test } from 'bun:test';
import { buildMockATCProfileSecrets } from './build-mock-atc-profile-secrets.ts';

test('it builds the secrets that the daemon’s auth profiles name', () => {
  expect(buildMockATCProfileSecrets()).toStrictEqual([
    {
      name: 'claude-setup-token',
      kind: 'static',
      rules: [{ host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' }],
      env: [],
      imps: [],
      createdAt: '2026-10-07T12:00:00.000Z',
    },
    {
      name: 'github-imp-agents',
      kind: 'static',
      rules: [
        { host: 'github.com', header: 'authorization', scheme: 'basic' },
        { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
      ],
      env: [],
      imps: [],
      createdAt: '2026-10-07T12:00:00.000Z',
    },
    {
      name: 'linear-imp-agents',
      kind: 'static',
      rules: [{ host: 'mcp.linear.app', header: 'authorization', scheme: 'bearer' }],
      env: [],
      imps: [],
      createdAt: '2026-10-07T12:00:00.000Z',
    },
    {
      name: 'op-connect',
      kind: 'static',
      rules: [{ host: 'op-connect.imp.internal', header: 'authorization', scheme: 'bearer' }],
      env: [],
      imps: [],
      createdAt: '2026-10-07T12:00:00.000Z',
    },
    {
      name: 'pepys-telemetry',
      kind: 'static',
      rules: [{ host: 'pepys.imp.internal', header: 'authorization', scheme: 'bearer' }],
      env: [],
      imps: [],
      createdAt: '2026-10-07T12:00:00.000Z',
    },
    {
      name: 'gh-read',
      kind: 'github-app',
      rules: [
        { host: 'github.com', header: 'authorization', scheme: 'basic', user: 'x-access-token' },
        { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
        { host: 'uploads.github.com', header: 'authorization', scheme: 'bearer' },
      ],
      env: ['GH_TOKEN', 'GITHUB_TOKEN'],
      imps: [],
      createdAt: '2026-10-07T12:00:00.000Z',
    },
    {
      name: 'gh-build',
      kind: 'github-app',
      rules: [
        { host: 'github.com', header: 'authorization', scheme: 'basic', user: 'x-access-token' },
        { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
        { host: 'uploads.github.com', header: 'authorization', scheme: 'bearer' },
      ],
      env: ['GH_TOKEN', 'GITHUB_TOKEN'],
      imps: [],
      createdAt: '2026-10-07T12:00:00.000Z',
    },
    {
      name: 'codex-chatgpt',
      kind: 'oauth',
      rules: [{ host: 'chatgpt.com', header: 'authorization', scheme: 'bearer' }],
      env: [],
      imps: [],
      createdAt: '2026-10-07T12:00:00.000Z',
    },
    {
      name: 'files-upload',
      kind: 'static',
      rules: [{ host: 'files.geoff.cloud', header: 'authorization', scheme: 'bearer' }],
      env: [],
      imps: [],
      createdAt: '2026-10-07T12:00:00.000Z',
    },
    {
      name: 'stickybeak',
      kind: 'static',
      rules: [{ host: 'stickybeak.imp.internal', header: 'authorization', scheme: 'bearer' }],
      env: [],
      imps: [],
      createdAt: '2026-10-07T12:00:00.000Z',
    },
  ]);
});

test('it builds fresh secrets on each call, so one test’s changes never reach another', () => {
  const first = buildMockATCProfileSecrets();

  first.pop();

  expect(buildMockATCProfileSecrets()).toHaveLength(10);
});
