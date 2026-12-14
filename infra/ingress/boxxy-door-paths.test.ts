import { expect, test } from 'bun:test';
import { DEFAULT_PATHS } from '@zgeoff/mcp-auth';
import { boxxyDoorPaths } from './boxxy-door-paths.ts';

test('it lists the door paths that the OAuth server serves, leaving out the root alias', () => {
  const { root: _root, ...machine } = DEFAULT_PATHS.machine;

  expect({
    browser: [...boxxyDoorPaths.browser].toSorted(),
    machine: [...boxxyDoorPaths.machine].toSorted(),
  }).toStrictEqual({
    browser: Object.values(DEFAULT_PATHS.browser).toSorted(),
    machine: Object.values(machine).toSorted(),
  });
});
