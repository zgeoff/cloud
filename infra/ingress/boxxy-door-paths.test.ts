import { expect, test } from 'bun:test';
import path from 'node:path';
import { DEFAULT_PATHS } from '@zgeoff/mcp-auth';
import { z } from 'zod';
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

// The door the image ships resolves mcp-auth from the install's own lockfile, and the test above
// reads infra's copy, so the two must be the same release for the test to check the door's paths.
// The lockfile can hold other mcp-auth releases for test tools, so read the door package's pin.
test("it pins the mcp-auth release that the boxxy install's door resolves", async () => {
  const lockfile = await Bun.file(
    path.join(import.meta.dir, '..', '..', 'deploy', 'boxxy', 'bun.lock'),
  ).text();

  const packageFile: unknown = await Bun.file(
    path.join(import.meta.dir, '..', 'package.json'),
  ).json();

  const infraPackage = z
    .object({ devDependencies: z.object({ '@zgeoff/mcp-auth': z.string() }) })
    .parse(packageFile);

  const resolved =
    /^ {4}"@boxxy\/auth-oauth": \["@boxxy\/auth-oauth@[^"]+", "", \{ "dependencies": \{[^}]*"@zgeoff\/mcp-auth": "(?<version>[^"]+)"/mu.exec(
      lockfile,
    )?.groups?.['version'];

  expect(resolved).toBe(infraPackage.devDependencies['@zgeoff/mcp-auth']);
});
