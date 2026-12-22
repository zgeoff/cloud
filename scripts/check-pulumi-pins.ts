// The generated SDK (sdk/onidel/package.json) must depend on the @pulumi/pulumi version of
// infra/package.json: a mismatch means a pin changed without a regenerated SDK.
// Run as `bun scripts/check-pulumi-pins.ts [<repo root>]`.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findJSONField } from './find-json-field.ts';

export interface CheckPulumiPinsOptions {
  readonly root: string;

  // a match prints nothing, on stdout or stderr
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

export async function checkPulumiPins(options: Readonly<CheckPulumiPinsOptions>): Promise<number> {
  const infra = await readPin(join(options.root, 'infra', 'package.json'));
  const sdk = await readPin(join(options.root, 'sdk', 'onidel', 'package.json'));

  if (infra !== '' && infra === sdk) {
    return 0;
  }

  options.printErr(
    `@pulumi/pulumi pins differ: infra/package.json has '${infra}', sdk/onidel/package.json has '${sdk}'\n`,
  );

  options.printErr("change infra's pin, then run: bun run sdk:gen\n");

  return 1;
}

// empty for a file with no pin; a file that is missing or no JSON throws
async function readPin(path: string): Promise<string> {
  const text = await readFile(path, 'utf8');

  const manifest: unknown = JSON.parse(text);
  const pin = findJSONField(findJSONField(manifest, 'dependencies'), '@pulumi/pulumi');

  return typeof pin === 'string' ? pin : '';
}

if (import.meta.main) {
  const given = process.argv[2] ?? '';

  process.exitCode = await checkPulumiPins({
    root: given === '' ? join(import.meta.dir, '..') : given,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
