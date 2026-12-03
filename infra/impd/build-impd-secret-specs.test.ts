import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { exposure, topology } from '@zgeoff/cloud-topology';
import { buildImpdSecretSpecs } from './build-impd-secret-specs.ts';

test("it declares each secret with impd's name, its value and the binding impd holds", () => {
  const values = {
    boxxy: output('boxxy-worker-token-for-tests'),
    'boxxy-github-token': output('ghs_boxxy0token0for0tests'),
    'pepys-telemetry': output('pepys-telemetry-token-for-tests'),
    'op-connect': output('connect-token-for-tests'),
    'preview-model': output('sk-ant-model-credential-for-tests'),
    'preview-model-counted': output('sk-ant-model-credential-for-tests'),
    'github-imp-agents': output('ghp_agents0token0for0tests'),
    'linear-imp-agents': output('lin_api_agents_token_for_tests'),
  };

  expect(buildImpdSecretSpecs(values, topology, exposure)).toStrictEqual([
    {
      name: 'boxxy',
      args: {
        name: 'boxxy',
        value: values.boxxy,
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
    },
    {
      name: 'boxxy-github-token',
      args: {
        name: 'boxxy-github-token',
        value: values['boxxy-github-token'],
        binding: { preset: 'github' },
      },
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
    },
    {
      name: 'preview-model',
      args: {
        name: 'preview-model',
        value: values['preview-model'],
        binding: {
          kind: 'static',
          rules: [{ host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' }],
        },
      },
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
    },
    {
      name: 'github-imp-agents',
      args: {
        name: 'github-imp-agents',
        value: values['github-imp-agents'],
        binding: { preset: 'github' },
      },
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
    },
  ]);
});
