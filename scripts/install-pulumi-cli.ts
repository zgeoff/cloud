import { access, appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { match } from 'ts-pattern';
import { findJSONField } from './find-json-field.ts';
import type { RunResult, Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';

export interface InstallPulumiCLIOptions {
  readonly run: Runner;

  // the command's arguments: none, or --cli-only to install no plugin
  readonly args: readonly string[];

  // infra's package.json, whose pins name the releases to install
  readonly infraManifestPath: string;

  readonly runnerTemp: string;

  // the runner's GITHUB_PATH file
  readonly githubPath: string;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

export type PluginInstall =
  | { readonly kind: 'skip' }
  | { readonly kind: 'missing-pin' }
  | { readonly kind: 'kubernetes'; readonly version: string };

const releases = 'https://get.pulumi.com/releases/sdk';

// curl retries a timeout and an HTTP 408, 429, 500, 502, 503 or 504, which a CDN can answer for a
// moment. --max-time ends a stalled attempt, so curl can retry it: the five attempts and their
// backoff take at most 465 s, inside the runner's 600 s limit on one subprocess.
const retry = ['--retry', '4', '--retry-connrefused', '--max-time', '90'] as const;

// Installs the Pulumi CLI at infra's @pulumi/pulumi pin, so the SDK check and the preview test of
// the port-forward guard have no pin of their own, and then the Kubernetes provider plugin at
// infra's pin, which that test runs. Nothing is extracted unless the tarball's checksum matches.
export async function installPulumiCLI(
  options: Readonly<InstallPulumiCLIOptions>,
): Promise<number> {
  const parsed = parseInstallArgs(options.args);

  if (parsed === undefined) {
    options.printErr('usage: install-pulumi-cli.ts [--cli-only]\n');

    return 2;
  }

  if (options.runnerTemp === '') {
    options.printErr(
      'install-pulumi-cli: RUNNER_TEMP: set RUNNER_TEMP to the directory the CLI goes in\n',
    );

    return 1;
  }

  if (options.githubPath === '') {
    options.printErr(
      'install-pulumi-cli: GITHUB_PATH: set GITHUB_PATH to the file that takes the paths for later steps\n',
    );

    return 1;
  }

  const manifestText = await readFile(options.infraManifestPath, 'utf8');

  const manifest: unknown = JSON.parse(manifestText);
  const dependencies = findJSONField(manifest, 'dependencies');

  // a missing pin asks for release "null", which the download refuses
  const pin = findJSONField(dependencies, '@pulumi/pulumi');
  const version = typeof pin === 'string' ? pin : 'null';
  const tarball = `pulumi-v${version}-linux-x64.tar.gz`;

  // a missing directory fails here: a spawn in it would report the program as not installed
  await access(options.runnerTemp);

  const inTemp = { cwd: options.runnerTemp };

  const downloaded = await runPrinted(
    options,
    ['curl', '-fsSLO', ...retry, `${releases}/${tarball}`],
    inTemp,
  );

  if (downloaded.exitCode !== 0) {
    return downloaded.exitCode;
  }

  const checked = await runChecksum(options, version, tarball);

  if (checked !== 0) {
    return checked;
  }

  const extracted = await runPrinted(options, ['tar', '-xzf', tarball], inTemp);

  if (extracted.exitCode !== 0) {
    return extracted.exitCode;
  }

  await appendFile(options.githubPath, `${options.runnerTemp}/pulumi\n`);

  return match(pickPluginInstall(dependencies, parsed.cliOnly))
    .with({ kind: 'skip' }, () => Promise.resolve(0))
    .with({ kind: 'missing-pin' }, () => Promise.resolve(1))
    .with({ kind: 'kubernetes' }, async (plugin) => {
      const installed = await runPrinted(
        options,
        [
          join(options.runnerTemp, 'pulumi', 'pulumi'),
          'plugin',
          'install',
          'resource',
          'kubernetes',
          plugin.version,
        ],
        inTemp,
      );

      return installed.exitCode;
    })
    .exhaustive();
}

// undefined for an argument the command doesn't take
export function parseInstallArgs(
  args: readonly string[],
): { readonly cliOnly: boolean } | undefined {
  try {
    const parsed = parseArgs({
      args: [...args],
      options: { 'cli-only': { type: 'boolean', default: false } },
      strict: true,
      allowPositionals: false,
    });

    return { cliOnly: parsed.values['cli-only'] };
  } catch {
    return undefined;
  }
}

export function pickPluginInstall(dependencies: unknown, cliOnly: boolean): PluginInstall {
  if (cliOnly) {
    return { kind: 'skip' };
  }

  const kubernetes = findJSONField(dependencies, '@pulumi/kubernetes');

  return typeof kubernetes === 'string'
    ? { kind: 'kubernetes', version: kubernetes }
    : { kind: 'missing-pin' };
}

async function runPrinted(
  options: Readonly<InstallPulumiCLIOptions>,
  argv: readonly string[],
  runOptions: Readonly<{ cwd: string; stdin?: Buffer }>,
): Promise<RunResult> {
  const result = await options.run(argv, runOptions);

  options.printOut(result.stdout.toString());
  options.printErr(result.stderr.toString());

  return result;
}

// Checks the downloaded tarball against its line of the release's checksum file. sha256sum runs
// even after a failed download of that file, and refuses the empty list.
async function runChecksum(
  options: Readonly<InstallPulumiCLIOptions>,
  version: string,
  tarball: string,
): Promise<number> {
  const listed = await options.run(
    ['curl', '-fsSL', ...retry, `${releases}/pulumi-${version}-checksums.txt`],
    {
      cwd: options.runnerTemp,
    },
  );

  options.printErr(listed.stderr.toString());

  const lines = listed.stdout
    .toString()
    .split('\n')
    .filter((line) => line.endsWith(` ${tarball}`))
    .map((line) => `${line}\n`);

  const checked = await runPrinted(options, ['sha256sum', '-c', '-'], {
    cwd: options.runnerTemp,
    stdin: Buffer.from(lines.join('')),
  });

  // as bash's pipefail: the check's failure, or else the download's
  return checked.exitCode === 0 ? listed.exitCode : checked.exitCode;
}

if (import.meta.main) {
  process.exitCode = await installPulumiCLI({
    run: runProcess,
    args: process.argv.slice(2),
    infraManifestPath: join(import.meta.dir, '..', 'infra', 'package.json'),
    runnerTemp: process.env['RUNNER_TEMP'] ?? '',
    githubPath: process.env['GITHUB_PATH'] ?? '',
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
