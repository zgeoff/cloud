// After the NixOS install, stores the k3s kubeconfig in 1Password and references it from .env:
// `bun scripts/connect-k3s.ts [<host>]`. Safe to run again. It stores before it writes .env, so a
// second run after a failed .env write completes it.

import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { topology } from '@zgeoff/cloud-topology';
import { findJSONField } from './find-json-field.ts';
import type { AttachedRunner } from './run-attached-process.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import type { Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';
import { toPipedStdinArgv } from './to-piped-stdin-argv.ts';

export interface ConnectK3sOptions {
  readonly args: readonly string[];

  // the shared constants, which hold k3s's API port
  readonly constantsPath: string;

  // the .env that gets the kubeconfig's reference
  readonly dotenvPath: string;

  // runs the calls whose output nobody sees
  readonly run: Runner;

  // runs the calls that may ask the person to approve them on stderr
  readonly runAttached: AttachedRunner;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

const item = 'k3s-kubeconfig';
const ref = `op://cloud-deploy/${item}/kubeconfig.yaml`;

export async function connectK3s(options: Readonly<ConnectK3sOptions>): Promise<number> {
  const [given = ''] = options.args;
  const host = given === '' ? topology.tailnet.nodes.geoffcloud.address : given;

  const port = await readAPIPort(options.constantsPath);

  if (port === undefined) {
    return 1;
  }

  const read = await options.runAttached(
    ['ssh', `root@${host}`, 'cat', '/etc/rancher/k3s/k3s.yaml'],
    {
      captureStdout: true,
    },
  );

  options.printErr(read.stderr.toString());

  if (read.exitCode !== 0) {
    return read.exitCode;
  }

  const reached = await checkAPI(options, read.stdout, `https://${host}:${port}/livez`);

  if (reached !== 0) {
    return reached;
  }

  const stored = await writeKubeconfig(options, toTailnetKubeconfig(read.stdout, host, port));

  if (stored !== 0) {
    return stored;
  }

  const referenced = await writeReference(options);

  if (referenced !== 0) {
    return referenced;
  }

  // a new server address replaces the Kubernetes provider, and every volume claim under it, when the
  // stack has recorded no cluster identifier, so the person reads the plan before an apply
  options.printOut(
    `stored ${ref}; before you apply, run: bun run ops:preview -- --refresh --run-program --diff\n`,
  );

  return 0;
}

async function readAPIPort(path: string): Promise<number | undefined> {
  const text = await readFile(path, 'utf8');

  const constants: unknown = JSON.parse(text);
  const port = findJSONField(findJSONField(constants, 'k3s'), 'apiPort');

  return typeof port === 'number' ? port : undefined;
}

// Asks the API at the new address before the shared kubeconfig changes. Any HTTP answer passes, a 401
// included; an address that the API's certificate lacks fails.
async function checkAPI(options: Readonly<ConnectK3sOptions>, kubeconfig: Buffer, url: string) {
  const authority =
    /certificate-authority-data: (?<data>\S+)/u.exec(kubeconfig.toString())?.groups?.['data'] ?? '';

  const answered = await options.runAttached(
    ['curl', '-sS', '-o', '/dev/null', '--max-time', '10', '--cacert', '/dev/stdin', url],
    { stdin: Buffer.from(authority, 'base64'), captureStdout: true },
  );

  options.printErr(answered.stderr.toString());

  if (answered.exitCode !== 0) {
    options.printErr(`stored nothing: ${url} did not answer with a certificate valid for it\n`);
  }

  return answered.exitCode;
}

async function writeKubeconfig(options: Readonly<ConnectK3sOptions>, kubeconfig: Buffer) {
  const found = await options.run(['op', 'item', 'get', item, '--vault', 'cloud-deploy']);

  const action =
    found.exitCode === 0
      ? ['edit', item, '--vault', 'cloud-deploy']
      : ['create', '--vault', 'cloud-deploy', '--title', item];

  const written = await options.runAttached(
    toPipedStdinArgv(['op', 'document', ...action, '--file-name', 'kubeconfig.yaml', '-']),
    { stdin: kubeconfig, captureStdout: true },
  );

  options.printErr(written.stderr.toString());

  return written.exitCode;
}

// the kubeconfig with each line's server set to the host, ending in one newline
function toTailnetKubeconfig(kubeconfig: Buffer, host: string, port: number): Buffer {
  const lines = kubeconfig
    .toString()
    .replace(/\n+$/u, '')
    .split('\n')
    .map((line) => line.replace(`https://127.0.0.1:${port}`, () => `https://${host}:${port}`));

  return Buffer.from(`${lines.join('\n')}\n`);
}

// appends the reference unless a line of .env already sets it
async function writeReference(options: Readonly<ConnectK3sOptions>) {
  const listed = await options.run(['grep', '-q', '^K3S_KUBECONFIG=', options.dotenvPath]);

  options.printErr(listed.stderr.toString());

  if (listed.exitCode === 0) {
    return 0;
  }

  try {
    await appendFile(
      options.dotenvPath,
      `\n# k3s API over the tailnet (#6)\nK3S_KUBECONFIG=${ref}\n`,
    );
  } catch (error) {
    options.printErr(`connect-k3s: ${options.dotenvPath}: ${formatAppendError(error)}\n`);

    return 1;
  }

  return 0;
}

function formatAppendError(error: unknown): string {
  if (findJSONField(error, 'code') === 'EACCES') {
    return 'Permission denied';
  }

  return error instanceof Error ? error.message : String(error);
}

if (import.meta.main) {
  process.exitCode = await connectK3s({
    args: process.argv.slice(2),
    constantsPath: join(import.meta.dir, '../packages/topology/constants.json'),

    // relative to the folder the person runs it in
    dotenvPath: '.env',
    run: runProcess,
    runAttached: runAttachedProcess,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
