import { expect, onTestFinished, test } from 'bun:test';
import { output, runtime } from '@pulumi/pulumi';
import { z } from 'zod';
import { buildMockGithubAppKey } from '../src/test-utils/build-mock-github-app-key.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { createHomeImpd } from './create-home-impd.ts';

interface HookRequest {
  readonly getName: () => string;
  readonly getOnDryRun: () => boolean;
}

test('it adopts only home resources, preserving the CLI, build and daemon credentials and grants', async () => {
  const inputs = new Map<string, Record<string, unknown>>();
  const providers = new Set<string | undefined>();
  const ids = new Map<string, string | undefined>();

  const schema = z.record(z.string(), z.unknown());

  await runtime.setMocks(
    {
      newResource: (args) => {
        const state = schema.parse(args.inputs);

        inputs.set(args.name, state);

        if (args.type.startsWith('impz:')) {
          providers.add(args.provider);
        }

        if (args.name.startsWith('home-')) {
          ids.set(args.name, args.id);
        }

        return {
          id: args.id || 'orchard',
          state: {
            ...state,
            ref: { name: state['name'], generation: 'orchard' },
            digest: 'sha256:2cdbdced2e493da98397988c0b9d4da21e8d4e4294a9bda51ee17d2df95e246a',
          },
        };
      },
      call: (args) => schema.parse(args.inputs),
    },
    'geoff-cloud',
    'test',
  );

  onTestFinished(() => {
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  // Pulumi's mock monitor lacks the hook registration RPC. Record the same request as the engine.
  const hooks: string[] = [];
  const monitor = runtime.getMonitor();

  if (monitor === undefined) {
    throw new Error('Pulumi mock monitor is missing');
  }

  Object.assign(monitor, {
    registerResourceHook(request: HookRequest, done: (error: null) => void) {
      hooks.push(`${request.getName()}:${String(request.getOnDryRun())}`);

      done(null);
    },
  });

  const home = createHomeImpd({
    token: output('orchard-remote'),
    homeToken: output('orchard-local'),
    grafanaToken: output('orchard-metrics'),
    githubApp: { clientID: 'orchard-app' },
    secretValues: {
      'boxxy-imp-door': output('orchard-door'),
      'nixie-preview-model': output('orchard-preview'),
      'github-imp-agents': output('orchard-git'),
      'linear-imp-agents': output('orchard-issues'),
      'gh-read': output(buildMockGithubAppKey()),
      'gh-build': output(buildMockGithubAppKey()),
      'pepys-telemetry': output('orchard-logs'),
      'op-connect': output('orchard-vault'),
      stickybeak: output('orchard-site'),
    },
  });

  await Promise.all([...home.tokens, home.image].map((resource) => resolveOutput(resource.id)));

  expect(hooks).toStrictEqual(['import-home-impd:true']);

  expect(inputs.get('impd-home')).toMatchObject({
    url: 'http://100.77.108.100:7071',
    token: { value: 'orchard-local' },
  });

  expect([...providers]).toStrictEqual([
    expect.toStartWith('urn:pulumi:test::geoff-cloud::pulumi:providers:impz::impd-home::'),
  ]);

  expect(Object.fromEntries(ids)).toStrictEqual({
    'home-agent-image-build': 'agent-image-build',
    'home-cli-home-pc': 'cli-home-pc',
    'home-atc-home': 'atc-home',
    'home-ubuntu': 'ubuntu',
    'home-stickybeak': 'stickybeak',
    'home-op-connect': 'op-connect',
    'home-pepys-telemetry': 'pepys-telemetry',
    'home-gh-build': 'gh-build',
    'home-gh-read': 'gh-read',
    'home-github-imp-agents': 'github-imp-agents',
    'home-linear-imp-agents': 'linear-imp-agents',
    'home-grafana-mcp-agents': 'grafana-mcp-agents',
  });

  expect(inputs.get('home-ubuntu')).toStrictEqual({
    name: 'ubuntu',
    source: { ref: 'mirror.gcr.io/library/ubuntu:24.04' },
  });

  expect(inputs.get('home-agent-image-build')).toStrictEqual({
    name: 'agent-image-build',
    scope: 'manage',
  });

  expect(inputs.get('home-cli-home-pc')).toStrictEqual({ name: 'cli-home-pc', scope: 'manage' });

  expect(inputs.get('home-atc-home')).toStrictEqual({
    name: 'atc-home',
    scope: 'manage',
    imps: ['harness-*'],
    grantable: [
      'claude-setup-token',
      'codex-chatgpt',
      'files-upload',
      { name: 'stickybeak', generation: 'orchard' },
      { name: 'pepys-telemetry', generation: 'orchard' },
      { name: 'op-connect', generation: 'orchard' },
      { name: 'github-imp-agents', generation: 'orchard' },
      { name: 'linear-imp-agents', generation: 'orchard' },
      { name: 'gh-read', generation: 'orchard' },
      { name: 'gh-build', generation: 'orchard' },
      { name: 'grafana-mcp-agents', generation: 'orchard' },
    ],
  });

  expect(inputs.get('home-grafana-mcp-agents')).toMatchObject({
    binding: {
      kind: 'static',
      rules: [
        {
          host: 'grafana.imp.internal',
          header: 'authorization',
          scheme: 'bearer',
          upstream: 'http://10.88.0.1:18090',
        },
      ],
    },
  });
});
