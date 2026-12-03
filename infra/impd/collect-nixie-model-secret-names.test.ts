import { expect, test } from 'bun:test';
import { collectNixieModelSecretNames } from './collect-nixie-model-secret-names.ts';

test("it names each profile's model secret by its ID, auth header and host, with bearer when the profile names no header", () => {
  const configText = `models:
  profiles:
    claude-fable:
      base_url: https://api.anthropic.com
    tern-mini:
      base_url: https://openrouter.ai/api/v1
      auth_header: x-api-key
images:
  profiles:
    gemini:
      provider: gemini
`;

  expect(collectNixieModelSecretNames(configText)).toStrictEqual([
    'nixie-model-b295c81bbaa9d19ea38',
    'nixie-model-6382d843c512c9dd4f7',
  ]);
});

test('it throws when a profile has no base URL', () => {
  expect(() =>
    collectNixieModelSecretNames('models:\n  profiles:\n    claude-fable:\n      model: fable\n'),
  ).toThrow();
});
