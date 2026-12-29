import { expect, test } from 'bun:test';
import { replaceNixieResources } from './replace-nixie-resources.ts';

test('it leaves every StatefulSet but nixie without replacement options', () => {
  const args = {
    custom: true,
    type: 'kubernetes:apps/v1:StatefulSet',
    name: 'other',
    props: {},
    opts: {},
  };

  expect(replaceNixieResources(args)).toBeUndefined();
});
