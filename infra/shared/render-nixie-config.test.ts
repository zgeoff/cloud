import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { exposure, topology } from '@zgeoff/cloud-topology';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { buildNixieImpConfig } from './build-nixie-imp-config.ts';
import { buildNixieSpendStopConfig } from './build-nixie-spend-stop-config.ts';
import { renderNixieConfig } from './render-nixie-config.ts';

test('it adds the imp and spendStop sections to the config text as its last keys', () => {
  const spendStop = setupTest().spendStop;

  const imp = {
    url: 'https://imps.example.test',
    host_addresses: ['192.0.2.1/24'],
    egress_deny: [],
  };

  expect(renderNixieConfig('server:\n  port: 8080\n', { imp, spendStop })).toBe(
    'server:\n  port: 8080\nimp: {"url":"https://imps.example.test","host_addresses":["192.0.2.1/24"],"egress_deny":[]}\nspendStop: {"control":"http://192.0.2.1:8791","token":"deployment:gateway-control","modelURL":"http://192.0.2.2:8789"}\n',
  );
});

test('it starts the sections on their own lines when the text lacks a final newline', () => {
  const spendStop = setupTest().spendStop;
  const imp = { url: 'https://imps.example.test', host_addresses: [], egress_deny: [] };

  expect(renderNixieConfig('server:\n  port: 8080', { imp, spendStop })).toBe(
    'server:\n  port: 8080\nimp: {"url":"https://imps.example.test","host_addresses":[],"egress_deny":[]}\nspendStop: {"control":"http://192.0.2.1:8791","token":"deployment:gateway-control","modelURL":"http://192.0.2.2:8789"}\n',
  );
});

test('it renders deploy/nixie/config.yaml as YAML holding the file’s keys and the built sections', async () => {
  const text = await readFile(new URL('../../deploy/nixie/config.yaml', import.meta.url), 'utf8');

  const file: unknown = Bun.YAML.parse(text);
  const sections = setupTest().sections;
  const rendered: unknown = Bun.YAML.parse(renderNixieConfig(text, sections));

  invariant(typeof file === 'object' && file !== null, 'expected the file to parse as a mapping');

  expect(file).not.toContainKey('imp');
  expect(file).not.toContainKey('spendStop');
  expect(rendered).toStrictEqual({ ...file, ...sections });
});

test('it uses Haiku 5.5 for activity and keeps conversation and tasks on Fable 5.2', async () => {
  const text = await readFile(new URL('../../deploy/nixie/config.yaml', import.meta.url), 'utf8');

  const profileSchema = z.object({
    model: z.string(),
    api: z.string(),
    harness: z.never().optional(),
    context_window: z.number().optional(),
    plan_login: z.boolean().optional(),
    cache_ttl: z.string().optional(),
  });

  const modelsSchema = z.object({
    roles: z.record(z.string(), z.string()),
    profiles: z.object({
      'fable-5-2-loop': profileSchema,
      'haiku-5-5': profileSchema,
    }),
  });

  const sections = setupTest().sections;
  const rendered: unknown = Bun.YAML.parse(renderNixieConfig(text, sections));

  expect(z.object({ models: modelsSchema }).parse(rendered).models).toStrictEqual({
    roles: {
      conversation: 'fable-5-2-loop',
      task: 'fable-5-2-loop',
      activity: 'haiku-5-5',
    },
    profiles: {
      'fable-5-2-loop': {
        model: 'claude-fable-5-2',
        api: 'anthropic-messages',
        context_window: 400_000,
        plan_login: true,
        cache_ttl: '1h',
      },
      'haiku-5-5': {
        model: 'claude-haiku-5-5',
        api: 'anthropic-messages',
        context_window: 1_000_000,
        plan_login: true,
      },
    },
  });
});

test('it uses a dedicated voice key and pins every selectable OpenRouter model', async () => {
  const text = await readFile(new URL('../../deploy/nixie/config.yaml', import.meta.url), 'utf8');

  const rendered: unknown = Bun.YAML.parse(renderNixieConfig(text, setupTest().sections));

  const profile = z.object({
    base_url: z.string(),
    provider_pin: z.string().min(1).optional(),
  });

  const profiles = z.record(z.string(), profile);
  const selectable = z.record(z.string(), z.object({ profile: z.string() }));

  const schema = z.object({
    voice: z.object({ provider: z.string(), credential: z.string() }),
    models: z.object({ profiles, selectable }),
  });

  const config = schema.parse(rendered);

  expect(config.voice).toStrictEqual({
    provider: 'grok-voice',
    credential: 'deployment:xai_voice',
  });

  const choices = Object.entries(config.models.selectable).map(([name, choice]) => {
    const entry = config.models.profiles[choice.profile];

    invariant(entry, 'every model choice names a configured profile');

    const endpoint = entry.base_url === 'https://openrouter.ai' ? entry.provider_pin : null;

    return [name, [choice.profile, endpoint]];
  });

  expect(Object.fromEntries(choices)).toStrictEqual({
    'haiku-5-5': ['haiku-5-5', null],
    'sonnet-5-5': ['sonnet-5-5', null],
    'opus-5-5': ['opus-5-5', null],
    'opus-5-6': ['opus-5-6', null],
    'opus-4-6': ['opus-4-6', null],
    'fable-5-1': ['fable-5-1', null],
    'fable-5-2': ['fable-5-2', null],
    'gemini-4-carbon': ['gemini-4-carbon', 'google-vertex/global'],
    'gpt-6-2-sol': ['gpt-6-2-sol', 'azure'],
    'kimi-k3-1-pro': ['kimi-k3-1-pro', 'fireworks'],
    'glm-5-3': ['glm-5-3', 'tenstorrent/fp8'],
    'grok-4-7': ['grok-4-7', 'xai/zdr'],
    'mistral-large-4': ['mistral-large-4', 'mistral/zdr'],
    'inkling-2-small': ['inkling-2-small', 'together'],
    'deepseek-v4-1-flash': ['deepseek-v4-1-flash', 'inference-net/fp8'],
    'gpt-6-2-astra': ['gpt-6-2-astra', 'azure'],
    'gpt-6-3-astra': ['gpt-6-3-astra', 'openai'],
    'gemini-4-hydrogen': ['gemini-4-hydrogen', 'google-vertex/global'],
    'muse-wonder': ['muse-wonder', 'google-vertex/global'],
    'muse-spark-1-3': ['muse-spark-1-3', 'google-vertex/global'],
    'gpt-6-luna': ['gpt-6-luna', null],
  });
});

function setupTest() {
  return {
    spendStop: {
      control: 'http://192.0.2.1:8791',
      token: 'deployment:gateway-control',
      modelURL: 'http://192.0.2.2:8789',
    },

    // the sections that infra renders into the ConfigMap from packages/topology
    sections: {
      imp: buildNixieImpConfig(topology),
      spendStop: buildNixieSpendStopConfig(topology, exposure),
    },
  };
}
