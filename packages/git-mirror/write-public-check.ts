import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const PUBLIC_CHECK_FILE = 'public-check';

// The time of the last check that found the repo public, in seconds, for git daemon's access hook.
export async function writePublicCheck(mirrorPath: string, nowMs: number): Promise<void> {
  await writeFile(join(mirrorPath, PUBLIC_CHECK_FILE), `${Math.floor(nowMs / 1000)}\n`, {
    mode: 0o644,
  });
}
