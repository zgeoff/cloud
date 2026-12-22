// Loads the rendered config with `sandbox-manifest --needed`, which validates it as `serve` does;
// `health` can't stand in, since nixie 0.177.0 it reads only the `server` section. Not covered:
// the secrets and services that `serve` reaches after the config loads.
import { expect, test } from 'bun:test';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { z } from 'zod';
import { parseNixieSandboxManifest } from '../../scripts/parse-nixie-sandbox-manifest.ts';
import { createRunID } from '../../scripts/src/test-utils/create-run-id.ts';
import { readStackImage } from '../../scripts/src/test-utils/read-stack-image.ts';
import { registerDockerCleanup } from '../../scripts/src/test-utils/register-docker-cleanup.ts';
import { runChecked } from '../../scripts/src/test-utils/run-checked.ts';

// The nixie image the stack config pins (nixie.image), pulled when the host lacks it.
async function setupTest() {
  const name = `nixie-config-${createRunID()}`;
  const tree = createTempDir('nixie-config-').path;

  registerDockerCleanup({ containers: [name] });

  const image = await readStackImage(
    join(import.meta.dir, '../../infra/Pulumi.prod.yaml'),
    'geoff-cloud:nixie',
    'image',
  );

  return {
    readSource: () => readFile(join(import.meta.dir, 'config.yaml'), 'utf8'),

    // the image's `sandbox-manifest --needed` command over the config as infra renders it into
    // nixie's ConfigMap, under the nixie container's user and security settings of the StatefulSet
    // that @heynixie/pulumi-k8s registers
    runLoad: async (source: string) => {
      const config = join(tree, 'config.yaml');
      const sourcePath = join(tree, 'source.yaml');

      await writeFile(sourcePath, source);

      // rendered by a program at the repo root, since the root package imports infra's modules
      // by no name
      const rendered = await runChecked(
        [
          'bun',
          '-e',
          `import { exposure, topology } from '@zgeoff/cloud-topology';
import { buildNixieImpConfig } from './infra/shared/build-nixie-imp-config.ts';
import { buildNixieSpendStopConfig } from './infra/shared/build-nixie-spend-stop-config.ts';
import { renderNixieConfig } from './infra/shared/render-nixie-config.ts';
const text = await Bun.file(process.env.SOURCE ?? '').text();
process.stdout.write(renderNixieConfig(text, {
  imp: buildNixieImpConfig(topology),
  spendStop: buildNixieSpendStopConfig(topology, exposure),
}));`,
        ],
        { cwd: join(import.meta.dir, '../..'), env: { SOURCE: sourcePath } },
      );

      await writeFile(config, rendered.stdout);
      await chmod(tree, 0o755);
      await chmod(config, 0o644);

      return run([
        'docker',
        'run',
        '--rm',

        // no pull progress on stderr when the host lacks the image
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
        image,
        'sandbox-manifest',
        '--needed',
      ]);
    },

    // the config with a harness on the task role's profile, which is a loop profile
    withLoopHarness: (source: string) => {
      const profile = z.looseObject({});
      const roles = z.looseObject({ task: z.string() });
      const models = z.looseObject({ roles, profiles: z.record(z.string(), profile) });
      const parsed = Bun.YAML.parse(source);
      const config = z.looseObject({ models }).parse(parsed);
      const task = config.models.profiles[config.models.roles.task];

      return Bun.YAML.stringify(
        {
          ...config,
          models: {
            ...config.models,
            profiles: {
              ...config.models.profiles,
              [config.models.roles.task]: { ...task, harness: 'agent-sdk' },
            },
          },
        },
        null,
        2,
      );
    },
  };
}

test('it loads the rendered config in the pinned nixie', async () => {
  const ctx = await setupTest();
  const source = await ctx.readSource();
  const result = await ctx.runLoad(source);

  const loaded: { readonly ok: boolean } = parseNixieSandboxManifest(result.stdout);

  // the image list changes with each nixie release, so the case reads it with the parser that the
  // deploy reads it with, which takes only a non-empty list of digest-pinned nixie images
  expect({ ...result, stdout: loaded.ok }).toStrictEqual({
    exitCode: 0,
    stdout: true,
    stderr: '',
  });
});

test('it refuses a legacy harness setting on a loop profile', async () => {
  const ctx = await setupTest();
  const source = await ctx.readSource();
  const result = await ctx.runLoad(ctx.withLoopHarness(source));

  expect({ ...result, stdout: result.stdout.replaceAll(/"time":"[^"]+",/gu, '') }).toStrictEqual({
    exitCode: 1,
    stdout:
      '{"event":"command.failed","command":"sandbox-manifest","error":"Error","message":"nixie refuses the deployment configuration in /etc/nixie/config.yaml:\\nmodels.profiles.fable-5-2-loop.harness: remove harness from the profile and set api and context_window"}\n',
    stderr: '',
  });
});
