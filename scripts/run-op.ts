import type { ATCCredentialsContext } from './load-atc-credentials-context.ts';
import { runOrExit } from './run-or-exit.ts';
import { toPipedStdinArgv } from './to-piped-stdin-argv.ts';

export async function runOp(
  context: Readonly<ATCCredentialsContext>,
  args: readonly string[],
  stdin?: Buffer,
): Promise<string> {
  // the service account token goes in the environment, never the argv
  const argv = ['op', ...args];
  const options = stdin === undefined ? { env: context.opEnv } : { env: context.opEnv, stdin };
  const command = stdin === undefined ? argv : toPipedStdinArgv(argv);

  const result = await runOrExit(context, command, options);

  return result.stdout.toString();
}
