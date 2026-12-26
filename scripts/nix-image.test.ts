import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

function setupTest() {
  const temp = createTempDir('nix-image-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    scripts: import.meta.dir,
    script: join(temp.path, 'read-pin.sh'),
    env: {},
  };
}

test('it pins the nix image by tag and digest', async () => {
  const ctx = setupTest();

  await writeFile(ctx.script, 'source "$1"\nprintf %s "$NIX_IMAGE"\n');

  const result = await runBashScript({
    ...ctx,
    args: [join(ctx.scripts, 'nix-image.sh')],
    commands: [],
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: expect.toSatisfy((pin: string) =>
      /^[a-z]+\/[a-z]+:[A-Za-z0-9_.-]+@sha256:[0-9a-f]{64}$/u.test(pin),
    ),
    stderr: '',
  });
});

test('it is the one source each nix script reads', async () => {
  const ctx = setupTest();

  const texts = await Promise.all(
    [
      'run-nixos-checks.ts',
      'write-nixos-checks-cache.ts',
      'switch-geoffcloud.sh',
      'pull-nix-image.sh',
    ].map((script) => Bun.file(join(ctx.scripts, script)).text()),
  );

  expect(texts).toSatisfyAll(
    (text: string) =>
      /source .*\/nix-image\.sh|nixImagePath: join\(import\.meta\.dir, 'nix-image\.sh'\)/u.test(
        text,
      ) && !/[n]ixos\/nix/u.test(text),
  );
});

test('it leaves no bare image reference under scripts', async () => {
  const ctx = setupTest();

  // every line under scripts/ that names the image, less the pin's own file and the whole pin. The
  // pattern spells the image with a bracket, so this file stays out of its own scan.
  await writeFile(
    ctx.script,
    'source "$1/nix-image.sh"\ngrep -rn "[n]ixos/nix" "$1" | { grep -v "^$1/nix-image\\.sh:" || true; } | { grep -v -F "$NIX_IMAGE" || true; }\n',
  );

  const result = await runBashScript({ ...ctx, args: [ctx.scripts], commands: ['grep'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});
