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

test('#listMirrors names each mirror by its .git folder, and skips a folder with no .git suffix or a repo name that ends in .git', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.directory, 'github.com/example-org/widgets.git'), { recursive: true });
  await mkdir(join(ctx.directory, 'github.com/example-org/gadgets'), { recursive: true });
  await mkdir(join(ctx.directory, 'github.com/example-org/tools.git.git'), { recursive: true });

  const mirrors = await listMirrors(ctx.directory);

  expect(mirrors).toStrictEqual([
    { owner: 'example-org', repo: 'widgets', path: 'github.com/example-org/widgets.git' },
  ]);
});

test('#listMirrors skips a symlink, and a folder that is not named in lower case', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.directory, 'github.com/example-org/Mixed.git'), { recursive: true });
  await mkdir(join(ctx.directory, 'elsewhere'), { recursive: true });

  await symlink(
    join(ctx.directory, 'elsewhere'),
    join(ctx.directory, 'github.com/example-org/linked.git'),
  );

  const mirrors = await listMirrors(ctx.directory);

  expect(mirrors).toStrictEqual([]);
});
