import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildGitEnv } from './build-git-env.ts';

async function setupTest() {
  const folder = await mkdtemp(path.join(tmpdir(), "boxxy-git-env-o'k-"));

  onTestFinished(() => rm(folder, { recursive: true, force: true }));

  const tokenFile = path.join(folder, 'read-token');

  return {
    tokenFile,
    saveToken: (token: string) => writeFile(tokenFile, token, { mode: 0o600 }),

    // asks git, as a fetch would, for its credential for a github.com URL
    fillCredential: async (url: string) => {
      const child = Bun.spawn(['git', 'credential', 'fill'], {
        cwd: folder,
        env: buildGitEnv({ PATH: process.env['PATH'], HOME: folder }, tokenFile),
        stdin: new TextEncoder().encode(`url=${url}\n\n`),
        stdout: 'pipe',
        stderr: 'pipe',
      });

      const [stdout, code] = await Promise.all([child.stdout.text(), child.exited]);

      return { stdout, code };
    },
  };
}

// the folder's name holds an apostrophe, which a path quoted into the helper's shell would break on
test('it hands git the token the keeper saved last for a github.com repo', async () => {
  const ctx = await setupTest();

  await ctx.saveToken('ghs_first');
  await ctx.saveToken('ghs_second');

  const filled = await ctx.fillCredential('https://github.com/acme/widgets.git');

  expect(filled).toStrictEqual({
    stdout: 'protocol=https\nhost=github.com\nusername=x-access-token\npassword=ghs_second\n',
    code: 0,
  });
});

test('it hands git no credential for a host other than github.com', async () => {
  const ctx = await setupTest();

  await ctx.saveToken('ghs_first');

  const filled = await ctx.fillCredential('https://gitlab.example/acme/widgets.git');

  expect(filled).toStrictEqual({ stdout: '', code: 128 });
});
