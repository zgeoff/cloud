import { expect, test } from 'bun:test';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { updateEnv } from '@zgeoff/testing';
import { resolveAlertToolsDir } from './resolve-alert-tools-dir.ts';

test('it returns ALERT_TOOLS_DIR as an absolute path', () => {
  updateEnv('ALERT_TOOLS_DIR', 'kettle/tools');

  expect(resolveAlertToolsDir()).toBe(resolve('kettle/tools'));
});

test('it returns cloud-alert-tools under XDG_CACHE_HOME with no ALERT_TOOLS_DIR', () => {
  updateEnv('ALERT_TOOLS_DIR', undefined);
  updateEnv('XDG_CACHE_HOME', '/kettle/cache');

  expect(resolveAlertToolsDir()).toBe('/kettle/cache/cloud-alert-tools');
});

test('it returns cloud-alert-tools under the home cache with neither variable', () => {
  updateEnv('ALERT_TOOLS_DIR', undefined);
  updateEnv('XDG_CACHE_HOME', undefined);

  expect(resolveAlertToolsDir()).toBe(join(homedir(), '.cache', 'cloud-alert-tools'));
});
