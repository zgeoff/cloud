import type { ImpzRenameCheck } from './make-impz-rename-check.ts';
import { makeImpzRenameCheck } from './make-impz-rename-check.ts';
import { parseJSONOutput } from './parse-json-output.ts';
import { renameImpzArgs } from './rename-impz-args.ts';
import type { HostIO } from './run-host-check.ts';
import { runHostCheck, runOnHost } from './run-host-check.ts';
import type { ScriptIO } from './run-or-exit.ts';
import { runOrExit } from './run-or-exit.ts';

export const impCLI = 'impz';

export function buildImpArgv(args: readonly string[]): readonly string[] {
  return [impCLI, ...args];
}

export function buildHostImpArgv(
  args: readonly string[],
  options: { readonly stdin?: boolean; readonly env?: readonly string[] } = {},
): readonly string[] {
  // podman passes stdin on only with -i, and a host script's text can sit on that stdin
  const input = options.stdin === true ? ['-i'] : [];

  // each env name passes podman's own value through, so a secret never enters the argv
  const env = (options.env ?? []).flatMap((name) => ['-e', name]);

  return ['podman', 'exec', ...input, ...env, 'imp-host', impCLI, ...args];
}

export function formatImpCommand(args: readonly string[]): string {
  return buildImpArgv(args).join(' ');
}

export async function loadImpJSON(
  io: Readonly<ScriptIO>,
  args: readonly string[],
): Promise<unknown> {
  const result = await runOrExit(io, buildImpArgv([...args, '--json']));

  return parseJSONOutput(result.stdout.toString(), formatImpCommand(args));
}

export async function loadHostImpJSON(
  io: Readonly<HostIO>,
  args: readonly string[],
  stdin?: Buffer,
): Promise<unknown> {
  const renamed = await checkHostImpzRenamed(io);

  // the renaming release always prints JSON, and refuses --json
  const installedArgs = renamed ? renameImpzArgs(args) : args;
  const flags = renamed ? [] : ['--json'];
  const argv = buildHostImpArgv([...installedArgs, ...flags], { stdin: stdin !== undefined });

  const text = await runOnHost(io, argv, stdin);

  return parseJSONOutput(text, formatImpCommand(installedArgs));
}

// Loads a call for a person to type in imp-host, in the form that the host's impz takes.
export async function loadHostImpCommand(
  io: Readonly<HostIO>,
  args: readonly string[],
): Promise<string> {
  const renamed = await checkHostImpzRenamed(io);

  const installedArgs = renamed ? renameImpzArgs(args) : args;

  return formatImpCommand(installedArgs);
}

// a script makes one HostIO per run, so each run asks its host once
const hostRenameChecks = new WeakMap<Readonly<HostIO>, ImpzRenameCheck>();

function checkHostImpzRenamed(io: Readonly<HostIO>): Promise<boolean> {
  const check = hostRenameChecks.get(io) ?? makeImpzRenameCheck();

  hostRenameChecks.set(io, check);

  return check(() => runHostCheck(io, buildHostImpArgv(['create', '--help'])));
}
