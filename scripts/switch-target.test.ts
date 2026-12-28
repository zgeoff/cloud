import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

// A script that sources the target's settings, as each switch script does, and prints a few.
async function setupTest() {
  const temp = createTempDir('switch-target-');
  const script = join(temp.path, 'print.sh');

  await writeFile(
    script,
    `set -euo pipefail\nsource '${join(import.meta.dir, 'switch-target.sh')}'\necho "$switch_target $switch_node $switch_tag $switch_inputs $switch_nix_store"\n`,
  );

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script,
    args: [],
    commands: ['dirname'],
  };
}

test('it acts on geoffcloud when SWITCH_TARGET is unset', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'geoffcloud geoffcloud deployed/host host-inputs.txt geoffcloud-nix-store\n',
    stderr: '',
  });
});

test('it acts on the home server when SWITCH_TARGET names it', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, env: { SWITCH_TARGET: 'geoffcloud-home' } });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      'geoffcloud-home geoffcloudHome deployed/home home-inputs.txt geoffcloud-home-nix-store\n',
    stderr: '',
  });
});

test.each(['geoffcloud-ovh', ''])(
  "it refuses SWITCH_TARGET '%s' with a usage error",
  async (value) => {
    const ctx = await setupTest();
    const result = await runBashScript({ ...ctx, env: { SWITCH_TARGET: value } });

    expect(result).toStrictEqual({
      exitCode: 2,
      stdout: '',
      stderr: `switch-target: SWITCH_TARGET must be geoffcloud or geoffcloud-home, not '${value}'\n`,
    });
  },
);
