import { readFile, writeFile } from 'node:fs/promises';
import { buildPinnedStackConfig } from './build-pinned-stack-config.ts';
import { parseImageRefs } from './parse-image-refs.ts';

export interface RunPinImagesOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly args: readonly string[];
  readonly readText: (path: string) => Promise<string>;
  readonly writeText: (path: string, text: string) => Promise<void>;
  readonly printErr: (text: string) => void;
}

// Rewrites the `image:` pin of each stack image in a stack config to the reference its environment
// variable holds: the images the run built, or the images the stack holds. It writes nothing when
// an image lacks a reference, and fails the run then, so no apply falls back to the checked-in pin.
export async function runPinImages(options: Readonly<RunPinImagesOptions>): Promise<number> {
  const [path] = options.args;

  if (options.args.length !== 1 || path === undefined) {
    options.printErr('usage: run-pin-images.ts <stack config>\n');

    return 2;
  }

  const refs = parseImageRefs(options.env);

  if (refs instanceof Error) {
    options.printErr(`${refs.message}\n`);

    return 1;
  }

  const current = await options.readText(path);

  const pinned = buildPinnedStackConfig(current, refs);

  if (pinned instanceof Error) {
    options.printErr(`${path}: ${pinned.message}\n`);

    return 1;
  }

  await options.writeText(path, pinned);

  return 0;
}

if (import.meta.main) {
  process.exitCode = await runPinImages({
    env: process.env,
    args: process.argv.slice(2),
    readText: (path) => readFile(path, 'utf8'),
    writeText: (path, text) => writeFile(path, text),
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
