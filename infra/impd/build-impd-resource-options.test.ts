import { expect, onTestFinished, test } from 'bun:test';
import { Provider } from '@impz/pulumi';
import { runtime } from '@pulumi/pulumi';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { buildImpdResourceOptions } from './build-impd-resource-options.ts';

test('it imports the resource by its name in impd through the provider, and retains it in impd on delete', async () => {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const provider = new Provider('impd', { url: 'https://dash.impz.example.net' });

  expect(buildImpdResourceOptions(provider, 'boxxy-github-token')).toStrictEqual({
    provider,
    import: 'boxxy-github-token',
    retainOnDelete: true,
  });
});
