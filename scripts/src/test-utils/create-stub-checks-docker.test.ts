import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubChecksDocker } from './create-stub-checks-docker.ts';

function setupTest() {
  return { directory: createTempDir('create-stub-checks-docker-').path };
}

test('it prints the check names as given, with no added newline', async () => {
  const docker = createStubChecksDocker({ checks: 'one\ntwo' });

  const answer = await docker({
    argv: `docker run x eval --raw path:/src?dir=nixos#checks.x86_64-linux --apply f`.split(' '),
    stdin: '',
    options: {},
  });

  expect(answer).toStrictEqual({ stdout: 'one\ntwo' });
});

test('it prints a derivation for each check and copies the source mount', async () => {
  const ctx = setupTest();
  const source = join(ctx.directory, 'source');
  const copy = join(ctx.directory, 'copy');

  await mkdir(source);
  await writeFile(join(source, 'flake.nix'), '{ }\n');

  const docker = createStubChecksDocker({ sourceCopy: copy });

  const answer = await docker({
    argv: [
      'docker',
      'run',
      '-v',
      `${source}:/src:ro`,
      'x',
      'path-info',
      '--derivation',
      'path:/src?dir=nixos#checks.x86_64-linux.one',
    ],
    stdin: '',
    options: {},
  });

  expect(answer).toStrictEqual({
    stdout: '/nix/store/00000000000000000000000000000000-one.drv\n',
  });

  expect(existsSync(join(copy, 'flake.nix'))).toBeTrue();
});

test('it fails a build with the error it was given', async () => {
  const docker = createStubChecksDocker({ buildError: "error: cannot build 'a'" });

  const answer = await docker({
    argv: ['docker', 'run', 'x', 'build', '--no-link', '-L', 'y'],
    stdin: '',
    options: {},
  });

  expect(answer).toStrictEqual({ exitCode: 1, stderr: "error: cannot build 'a'\n" });
});

test('it refuses to copy a path whose reference the cache lacks', async () => {
  const ctx = setupTest();

  const docker = createStubChecksDocker({
    pathInfo: '{"/nix/store/aaaa-one":{"references":["/nix/store/bbbb-two"]}}\n',
  });

  const answer = await docker({
    argv: [
      'docker',
      'run',
      '-v',
      `${ctx.directory}:/cache`,
      'x',
      'copy',
      '--no-recursive',
      '--stdin',
      '--to',
      'file:///cache?compression=zstd',
    ],
    stdin: '/nix/store/aaaa-one\n',
    options: {},
  });

  expect(answer).toStrictEqual({
    exitCode: 1,
    stderr:
      "error: cannot add '/nix/store/aaaa-one' to the binary cache because the reference '/nix/store/bbbb-two' is not valid\n",
  });
});

test('it leaves a call that neither script makes to the next handler', () => {
  const docker = createStubChecksDocker();

  expect(docker({ argv: ['docker', 'ps'], stdin: '', options: {} })).toBeUndefined();
});
