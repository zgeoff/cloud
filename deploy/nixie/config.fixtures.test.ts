import { expect, test } from 'bun:test';
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { z } from 'zod';
import { parseNixieSandboxManifest } from '../../scripts/parse-nixie-sandbox-manifest.ts';
import { createRunID } from '../../scripts/src/test-utils/create-run-id.ts';
import { pullPinnedImage } from '../../scripts/src/test-utils/pull-pinned-image.ts';
import { registerDockerCleanup } from '../../scripts/src/test-utils/register-docker-cleanup.ts';
import { runChecked } from '../../scripts/src/test-utils/run-checked.ts';

async function setupTest() {
  const name = `nixie-config-${createRunID()}`;
  const tree = createTempDir('nixie-config-').path;

  registerDockerCleanup({ containers: [name] });

  const rendered = await runChecked(
    [
      'bun',
      '--no-env-file',
      'infra/src/test-utils/render-nixie-fixture.ts',
      'infra/Pulumi.prod.yaml',
    ],
    { cwd: join(import.meta.dir, '../..') },
  );

  const schema = z.object({ image: z.string(), config: z.string(), expected: z.string() });
  const fixture = schema.parse(JSON.parse(rendered.stdout));

  await pullPinnedImage(fixture.image);

  return {
    fixture,
    runLoad: async (text: string) => {
      const config = join(tree, 'config.yaml');

      await writeFile(config, text);
      await chmod(tree, 0o755);
      await chmod(config, 0o644);

      return run([
        'docker',
        'run',
        '--rm',
        '--quiet',
        '--name',
        name,
        '--user',
        '10001:10001',
        '--read-only',
        '--security-opt',
        'no-new-privileges',
        '--cap-drop',
        'ALL',
        '--network',
        'none',
        '-v',
        `${config}:/etc/nixie/config.yaml:ro`,
        '-e',
        'NIXIE_CONFIG_PATH=/etc/nixie/config.yaml',
        fixture.image,
        'sandbox-manifest',
      ]);
    },
  };
}

test('it loads the kit config and reports all four pinned sandbox images', async () => {
  const ctx = await setupTest();

  const config = z.record(z.string(), z.unknown()).parse(Bun.YAML.parse(ctx.fixture.config));

  const mounted = parseNixieSandboxManifest(
    JSON.stringify({
      model: config['model_image'],
      code: config['code_image'],
      computer: config['computer_image'],
      draw: config['render_image'],
    }),
    ctx.fixture.expected,
  );

  expect(mounted.ok).toBe(true);

  const result = await ctx.runLoad(ctx.fixture.config);

  const manifest = parseNixieSandboxManifest(result.stdout, ctx.fixture.expected);

  expect({ ...result, stdout: manifest.ok }).toStrictEqual({
    exitCode: 0,
    stdout: true,
    stderr: '',
  });
});

test('it rejects an invalid wake interval in the mounted config', async () => {
  const ctx = await setupTest();

  const config = z.record(z.string(), z.unknown()).parse(Bun.YAML.parse(ctx.fixture.config));

  const result = await ctx.runLoad(JSON.stringify({ ...config, wake_after: 'invalid' }));

  expect(result.exitCode).toBe(1);
  expect(result.stdout).toContain('wake_after');
});
