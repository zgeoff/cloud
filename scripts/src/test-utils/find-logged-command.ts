export interface LoggedCommand {
  readonly argv: readonly string[];
  readonly logPath: string;

  // the caller keeps the command's stdout, so only its stderr goes to the log
  readonly keepsStdout: boolean;
}

// The command inside the bash call that a logged runner makes; undefined for any other call.
export function findLoggedCommand(argv: readonly string[]): LoggedCommand | undefined {
  const [program, flag, script = '', name, logPath = '', ...command] = argv;

  if (program !== 'bash' || flag !== '-c' || name !== 'bash' || !script.startsWith('log="$1"; ')) {
    return undefined;
  }

  return { argv: command, logPath, keepsStdout: !script.includes(' >> "$log"') };
}
