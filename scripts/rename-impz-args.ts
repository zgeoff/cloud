const renamedGroups: Readonly<Record<string, string>> = {
  image: 'images',
  secret: 'secrets',
  token: 'tokens',
};

const renamedCommands: Readonly<Record<string, string>> = {
  ls: 'list',
  new: 'create',
  rm: 'remove',
};

// Turns the arguments of impz 9.0.0-rc.7 into those of the release after it, which renames commands
// and refuses --json, because it always prints JSON. It knows the commands that the scripts run.
export function renameImpzArgs(args: readonly string[]): readonly string[] {
  const [command = '', ...rest] = args;
  const operands = rest.filter((arg) => arg !== '--json');
  const group = renamedGroups[command];

  if (group === undefined) {
    return [renamedCommands[command] ?? command, ...operands];
  }

  const [verb, ...others] = operands;

  return verb === undefined ? [group] : [group, renameVerb(command, verb), ...others];
}

function renameVerb(command: string, verb: string): string {
  return command === 'token' && verb === 'set' ? 'update' : (renamedCommands[verb] ?? verb);
}
