import { expect, test } from 'bun:test';
import { buildMockCredentialsHostScenario } from './build-mock-credentials-host-scenario.ts';

test('it builds a default credentials host scenario', () => {
  expect(buildMockCredentialsHostScenario()).toStrictEqual({
    host: '100.69.47.33',
    directory: '/var/lib/atc-daemon-secrets',
    impdPort: '7070',
    info: { version: '0.27.0', features: { grantableTokens: true } },
    secrets: [
      {
        name: 'glm',
        kind: 'static',
        rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        env: [],
        imps: [],
        createdAt: '2026-10-07T12:00:00.000Z',
      },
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
    ],
    tokens: [
      {
        name: 'atc-cloud',
        scope: 'manage',
        imps: ['harness-*'],
        sshKeys: [],
        grantable: [
          'claude-setup-token',
          'github-imp-agents',
          'glm',
          'linear-imp-agents',
          'op-connect',
          'pepys-telemetry',
          'gh-read',
          'gh-build',
          'codex-chatgpt',
          'files-upload',
          'stickybeak',
        ],
        createdAt: '2026-10-07T12:00:00.000Z',
      },
    ],
    files: {
      'gateway-token': { content: 'fixture-bearer\n', mode: '400' },
      'imp-token': { content: 'imp_fixture_saved\n', mode: '400' },
      'github-app.json': { content: '{"client_id":"Iv23fixture"}\n', mode: '400' },
    },
  });
});

test('it applies overrides on top of the defaults', () => {
  expect(
    buildMockCredentialsHostScenario({ secrets: [], files: {}, unreachable: true }),
  ).toMatchObject({
    host: '100.69.47.33',
    secrets: [],
    files: {},
    unreachable: true,
  });
});

test('it builds fresh state on each call, so one test’s changes never reach another', () => {
  const first = buildMockCredentialsHostScenario();
  const second = buildMockCredentialsHostScenario();

  first.secrets.push({ name: 'extra' });

  first.files['extra'] = { content: '', mode: '600' };

  expect(second.secrets).toHaveLength(11);

  expect(Object.keys(second.files)).toStrictEqual([
    'gateway-token',
    'imp-token',
    'github-app.json',
  ]);
});
