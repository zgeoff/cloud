import { expect, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listMirrors } from './list-mirrors.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'git-mirror-list-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  return { directory };
}

test('#listMirrors names each mirror by its folder, and skips one whose name ends in .git', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.directory, 'github.com/example-org/widgets.git'), { recursive: true });
  await mkdir(join(ctx.directory, 'github.com/example-org/gadgets'), { recursive: true });

  const mirrors = await listMirrors(ctx.directory);

  expect(mirrors.map((mirror) => mirror.path)).toStrictEqual(['github.com/example-org/gadgets']);
});

test('#listMirrors skips a symlink, and a folder that is not named in lower case', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.directory, 'github.com/example-org/Mixed'), { recursive: true });
  await mkdir(join(ctx.directory, 'elsewhere'), { recursive: true });

  await symlink(
    join(ctx.directory, 'elsewhere'),
    join(ctx.directory, 'github.com/example-org/linked'),
  );

  const mirrors = await listMirrors(ctx.directory);

  expect(mirrors).toStrictEqual([]);
});
