import { expect, onTestFinished, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listMirrors } from './list-mirrors.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'git-mirror-list-'));

  // a test may lock a folder, which has to open again before the directory can go
  onTestFinished(async () => {
    await Bun.$`chmod -R u+rwx ${directory}`;
    await rm(directory, { recursive: true, force: true });
  });

  return { directory };
}

test('#listMirrors names each mirror by its .git folder, and skips a folder with no .git suffix or a repo name that ends in .git', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.directory, 'github.com/example-org/widgets.git'), { recursive: true });
  await mkdir(join(ctx.directory, 'github.com/example-org/gadgets'), { recursive: true });
  await mkdir(join(ctx.directory, 'github.com/example-org/tools.git.git'), { recursive: true });

  const mirrors = await listMirrors(ctx.directory, () => {});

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

  const mirrors = await listMirrors(ctx.directory, () => {});

  expect(mirrors).toStrictEqual([]);
});

test('#listMirrors names no mirror before the first clone makes github.com', async () => {
  const ctx = await setupTest();
  const mirrors = await listMirrors(ctx.directory, () => {});

  expect(mirrors).toStrictEqual([]);
});

test('#listMirrors rejects when it cannot read github.com', async () => {
  // a device where the directory belongs fails the read with something other than a missing folder
  await expect(listMirrors('/dev/null', () => {})).rejects.toMatchObject({ code: 'ENOTDIR' });
});

// root reads a folder whatever its mode, and an agent session in an imp runs as root
test.skipIf(process.getuid?.() === 0)(
  "#listMirrors logs an owner's folder it cannot read, and names the mirrors of every other owner",
  async () => {
    const ctx = await setupTest();

    const locked = join(ctx.directory, 'github.com/locked-org');

    await mkdir(join(ctx.directory, 'github.com/example-org/widgets.git'), { recursive: true });
    await mkdir(locked, { recursive: true });
    await chmod(locked, 0o000);

    const logs: string[] = [];

    const mirrors = await listMirrors(ctx.directory, (line) => {
      logs.push(line);
    });

    expect(mirrors).toStrictEqual([
      { owner: 'example-org', repo: 'widgets', path: 'github.com/example-org/widgets.git' },
    ]);

    expect(logs).toStrictEqual([
      `git-mirror: skipped the mirrors of locked-org: EACCES: permission denied, scandir '${locked}'`,
    ]);
  },
);
