import { expect, test } from 'bun:test';
import { buildMockInstallEnv } from './build-mock-install-env.ts';

test('it sets the data folder and lets an override replace a variable', () => {
  const env = buildMockInstallEnv('/tmp/case', { BOXXY_PORT: '8090' });

  expect({ data: env['BOXXY_DATA'], port: env['BOXXY_PORT'] }).toStrictEqual({
    data: '/tmp/case',
    port: '8090',
  });
});
