import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toShellArg } from '../../to-shell-arg.ts';

// Writes a bash script that runs the command under run_with_file_modes, so a file mode that refuses
// it refuses a run as root too. Returns the commands the run links: only root needs setpriv.
export async function writeFileModesScript(
  path: string,
  command: string,
  uid = process.getuid?.(),
): Promise<readonly string[]> {
  const helper = join(import.meta.dir, 'shell/run-with-file-modes.sh');

  await writeFile(
    path,
    `source ${toShellArg(helper)}\nrun_with_file_modes "$BASH" ${toShellArg(command)} "$@"\n`,
  );

  return uid === 0 ? ['id', 'setpriv'] : ['id'];
}
