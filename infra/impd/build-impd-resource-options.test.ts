import { expect, onTestFinished, test } from 'bun:test';
import { Provider } from '@impz/pulumi';
import { runtime } from '@pulumi/pulumi';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { buildImpdResourceOptions } from './build-impd-resource-options.ts';

async function setupTest() {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  return { provider: new Provider('impd', { url: 'https://dash.impz.example.net' }) };
}

test('it imports an adopted resource by its name in impd through the provider, and retains it in impd on delete', async () => {
  const ctx = await setupTest();

  expect(buildImpdResourceOptions(ctx.provider, 'boxxy-github-token', 'adopted')).toStrictEqual({
    provider: ctx.provider,
    import: 'boxxy-github-token',
    retainOnDelete: true,
  });
});

test('it imports nothing for a resource the program creates, and retains it in impd on delete', async () => {
  const ctx = await setupTest();

  expect(buildImpdResourceOptions(ctx.provider, 'boxxy-imp-door', 'created')).toStrictEqual({
    provider: ctx.provider,
    retainOnDelete: true,
  });
});
