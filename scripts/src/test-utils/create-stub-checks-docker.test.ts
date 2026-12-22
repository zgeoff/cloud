import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { toShellArg } from '../../to-shell-arg.ts';
import { createStubChecksDocker } from './create-stub-checks-docker.ts';
import { runBashScript } from './run-bash-script.ts';

function setupTest() {
  const temp = createTempDir('create-stub-checks-docker-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(temp.path, 'run.sh'),
    args: [],
    commands: ['cat', 'cp', 'grep', 'jq', 'rm'],
    env: {},
  };
}

test('it prints the check names as given, with no added newline', async () => {
  const ctx = setupTest();

  createStubChecksDocker(ctx.stubDirectory, { checks: 'one\ntwo' });

  await writeFile(
    ctx.script,
    "docker run x eval --raw 'path:/src?dir=nixos#checks.x86_64-linux' --apply f\n",
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'one\ntwo', stderr: '' });
});

test('it prints a derivation for each check and copies the source mount', async () => {
  const ctx = setupTest();
  const source = join(ctx.tempDirectory, 'source');
  const copy = join(ctx.tempDirectory, 'copy');

  await mkdir(source);
  await writeFile(join(source, 'flake.nix'), '{ }\n');

  createStubChecksDocker(ctx.stubDirectory, { sourceCopy: copy });

  await writeFile(
    ctx.script,
    `docker run -v ${toShellArg(`${source}:/src:ro`)} x path-info --derivation 'path:/src?dir=nixos#checks.x86_64-linux.one'\n`,
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '/nix/store/00000000000000000000000000000000-one.drv\n',
    stderr: '',
  });

  expect(existsSync(join(copy, 'flake.nix'))).toBeTrue();
});

test('it fails a build with the error it was given', async () => {
  const ctx = setupTest();

  createStubChecksDocker(ctx.stubDirectory, { buildError: "error: cannot build 'a'" });

  await writeFile(ctx.script, 'docker run x build --no-link -L y\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: "error: cannot build 'a'\n",
  });
});

test('it refuses to copy a path whose reference the cache lacks', async () => {
  const ctx = setupTest();
  const cache = join(ctx.tempDirectory, 'cache');
  const pathInfoFile = join(ctx.tempDirectory, 'path-info');

  await mkdir(cache);
  await writeFile(pathInfoFile, '{"/nix/store/aaaa-one":{"references":["/nix/store/bbbb-two"]}}\n');

  createStubChecksDocker(ctx.stubDirectory, { pathInfoFile });

  await writeFile(
    ctx.script,
    `echo /nix/store/aaaa-one | docker run -v ${toShellArg(`${cache}:/cache`)} x copy --no-recursive --stdin --to 'file:///cache?compression=zstd'\n`,
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "error: cannot add '/nix/store/aaaa-one' to the binary cache because the reference '/nix/store/bbbb-two' is not valid\n",
  });
});

test('it refuses a call that neither script makes', async () => {
  const ctx = setupTest();

  createStubChecksDocker(ctx.stubDirectory);

  await writeFile(ctx.script, 'docker ps\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 97, stdout: '', stderr: 'unexpected: ps\n' });
});
