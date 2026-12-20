import { expect, test } from 'bun:test';
import { secret } from '@pulumi/pulumi';
import { buildOpCredentialTemplate } from './build-op-credential-template.ts';

test('it puts the key in the credential field of an item template', async () => {
  const template = await new Promise<string>((resolve) => {
    buildOpCredentialTemplate(secret('glsa_example')).apply(resolve);
  });

  expect(JSON.parse(template)).toStrictEqual({
    fields: [{ id: 'credential', type: 'CONCEALED', value: 'glsa_example' }],
  });
});

test('it escapes a key that holds a quote or a backslash', async () => {
  const template = await new Promise<string>((resolve) => {
    buildOpCredentialTemplate(secret(String.raw`a"b\c`)).apply(resolve);
  });

  expect(JSON.parse(template)).toStrictEqual({
    fields: [{ id: 'credential', type: 'CONCEALED', value: String.raw`a"b\c` }],
  });
});
