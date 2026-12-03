import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const PUBLIC_CHECK_FILE = 'public-check';

interface PublicCheckTimes {
  readonly nowMs: number;
  readonly repoIDDueAtMs: number;
}

// The time of the last check that found the repo public, in seconds, for git daemon's access hook.
// It writes nothing from the moment the daily repo ID check falls due, so a mirror whose ID check
// is overdue stops being served.
export async function writePublicCheck(mirrorPath: string, times: PublicCheckTimes): Promise<void> {
  if (times.nowMs >= times.repoIDDueAtMs) {
    return;
  }

  await writeFile(join(mirrorPath, PUBLIC_CHECK_FILE), `${Math.floor(times.nowMs / 1000)}\n`, {
    mode: 0o644,
  });
}
