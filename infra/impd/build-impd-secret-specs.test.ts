import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { exposure, topology } from '@zgeoff/cloud-topology';
import { buildMockGithubAppKey } from '../src/test-utils/build-mock-github-app-key.ts';
import { buildImpdSecretSpecs } from './build-impd-secret-specs.ts';

test("it declares each secret with impd's name, its value, the binding impd holds and whether the program created it", () => {
  const values = {
    'boxxy-imp-door': output('boxxy-imp-door-filler-for-tests'),
    stickybeak: output('stickybeak-agent-token-for-tests'),
    'pepys-telemetry': output('pepys-telemetry-token-for-tests'),
    'op-connect': output('connect-token-for-tests'),
    'preview-model-counted': output('sk-ant-model-credential-for-tests'),
    'github-imp-agents': output('ghp_agents0token0for0tests'),
    'linear-imp-agents': output('lin_api_agents_token_for_tests'),
    'gh-read': output(buildMockGithubAppKey()),
    'gh-build': output(buildMockGithubAppKey()),
  };

  const githubApp = { clientID: 'Iv23liOrchardApp' };

  expect(buildImpdSecretSpecs(values, githubApp, topology, exposure)).toStrictEqual([
    {
      name: 'boxxy-imp-door',
      args: {
        name: 'boxxy-imp-door',
        value: values['boxxy-imp-door'],
        binding: {
          kind: 'static',
          rules: [
            {
              host: 'boxxy.imp.internal',
              header: 'authorization',
              scheme: 'bearer',
              upstream: 'http://10.88.0.1:18084',
              identity: true,
            },
          ],
        },
      },
      origin: 'created',
    },
    {
      name: 'stickybeak',
      args: {
        name: 'stickybeak',
        value: values.stickybeak,
        binding: {
          kind: 'static',
          rules: [
            {
              host: 'stickybeak.imp.internal',
              header: 'authorization',
              scheme: 'bearer',
              upstream: 'http://10.88.0.1:18087',
            },
          ],
        },
      },
      origin: 'created',
    },
    {
      name: 'pepys-telemetry',
      args: {
        name: 'pepys-telemetry',
        value: values['pepys-telemetry'],
        binding: {
          kind: 'static',
          rules: [
            {
              host: 'pepys.imp.internal',
              header: 'authorization',
              scheme: 'bearer',
              upstream: 'http://10.88.0.1:18083',
              identity: true,
            },
          ],
        },
      },
      origin: 'adopted',
    },
    {
      name: 'op-connect',
      args: {
        name: 'op-connect',
        value: values['op-connect'],
        binding: {
          kind: 'static',
          rules: [
            {
              host: 'op-connect.imp.internal',
              header: 'authorization',
              scheme: 'bearer',
              upstream: 'http://10.88.0.1:18081',
            },
          ],
        },
      },
      origin: 'adopted',
    },
    {
      name: 'preview-model-counted',
      args: {
        name: 'preview-model-counted',
        value: values['preview-model-counted'],
        binding: {
          kind: 'static',
          rules: [
            {
              host: 'api.anthropic.com',
              header: 'authorization',
              scheme: 'bearer',
              upstream: 'http://10.88.0.1:18082',
            },
          ],
        },
      },
      origin: 'adopted',
    },
    {
      name: 'github-imp-agents',
      args: {
        name: 'github-imp-agents',
        value: values['github-imp-agents'],
        binding: { preset: 'github' },
      },
      origin: 'adopted',
    },
    {
      name: 'linear-imp-agents',
      args: {
        name: 'linear-imp-agents',
        value: values['linear-imp-agents'],
        binding: {
          kind: 'static',
          rules: [{ host: 'mcp.linear.app', header: 'authorization', scheme: 'bearer' }],
        },
      },
      origin: 'adopted',
    },
    {
      name: 'gh-read',
      args: {
        name: 'gh-read',
        value: values['gh-read'],
        binding: {
          kind: 'github-app',
          githubApp: {
            clientId: 'Iv23liOrchardApp',
            permissions: {
              contents: 'read',
              pull_requests: 'read',
              issues: 'read',
              checks: 'read',
              statuses: 'read',
              metadata: 'read',
            },
          },
        },
      },
      origin: 'created',
    },
    {
      name: 'gh-build',
      args: {
        name: 'gh-build',
        value: values['gh-build'],
        binding: {
          kind: 'github-app',
          githubApp: {
            clientId: 'Iv23liOrchardApp',
            permissions: {
              contents: 'write',
              workflows: 'write',
              pull_requests: 'write',
              issues: 'write',
              actions: 'read',
              checks: 'read',
              statuses: 'read',
              metadata: 'read',
            },
          },
        },
      },
      origin: 'created',
    },
  ]);
});
