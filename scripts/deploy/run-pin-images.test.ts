import { expect, test } from 'bun:test';
import { runPinImages } from './run-pin-images.ts';

function setupTest() {
  const config = `config:
  geoff-cloud:files:
    image: ghcr.io/zgeoff/cloud-files:old@sha256:3333333333333333333333333333333333333333333333333333333333333333
  geoff-cloud:pepys:
    image: ghcr.io/zgeoff/cloud-pepys:old@sha256:3333333333333333333333333333333333333333333333333333333333333333
  geoff-cloud:boxxy:
    image: ghcr.io/zgeoff/cloud-boxxy:old@sha256:3333333333333333333333333333333333333333333333333333333333333333
`;

  const built = {
    FILES_IMAGE:
      'ghcr.io/zgeoff/cloud-files:new@sha256:1111111111111111111111111111111111111111111111111111111111111111',
    PEPYS_IMAGE:
      'ghcr.io/zgeoff/cloud-pepys:new@sha256:2222222222222222222222222222222222222222222222222222222222222222',
    BOXXY_IMAGE:
      'ghcr.io/zgeoff/cloud-boxxy:new@sha256:1111111111111111111111111111111111111111111111111111111111111111',
  };

  const written: string[] = [];
  const errors: string[] = [];

  return {
    config,
    built,
    written,
    errors,
    run: (env: Readonly<Record<string, string>>, args: readonly string[] = ['stack.yaml']) =>
      runPinImages({
        env,
        args,
        readText: () => Promise.resolve(config),
        writeText: (_path, text) => {
          written.push(text);

          return Promise.resolve();
        },
        printErr: (text) => {
          errors.push(text);
        },
      }),
  };
}

test('it writes the images that the run built over the stack config pins', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(ctx.built);

  expect(exitCode).toBe(0);

  expect(ctx.written).toStrictEqual([
    ctx.config
      .replace(
        'cloud-files:old@sha256:3333333333333333333333333333333333333333333333333333333333333333',
        'cloud-files:new@sha256:1111111111111111111111111111111111111111111111111111111111111111',
      )
      .replace(
        'cloud-pepys:old@sha256:3333333333333333333333333333333333333333333333333333333333333333',
        'cloud-pepys:new@sha256:2222222222222222222222222222222222222222222222222222222222222222',
      )
      .replace(
        'cloud-boxxy:old@sha256:3333333333333333333333333333333333333333333333333333333333333333',
        'cloud-boxxy:new@sha256:1111111111111111111111111111111111111111111111111111111111111111',
      ),
  ]);

  expect(ctx.errors).toStrictEqual([]);
});

test('it fails and writes nothing when the run built no image of one', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run({ ...ctx.built, PEPYS_IMAGE: '' });

  expect(exitCode).toBe(1);
  expect(ctx.written).toStrictEqual([]);

  expect(ctx.errors).toStrictEqual([
    'PEPYS_IMAGE is empty: no image of pepys reached the deploy\n',
  ]);
});

test('it fails with a usage error when no stack config is named', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(ctx.built, []);

  expect(exitCode).toBe(2);
  expect(ctx.errors).toStrictEqual(['usage: run-pin-images.ts <stack config>\n']);
});
