import type { RunOptions } from '@zgeoff/testing/process';
import { buildPullImageArgv } from '../../build-pull-image-argv.ts';
import { runChecked } from './run-checked.ts';

// Pulls a pinned registry image through scripts/pull-image.sh before a case's first `docker run`,
// which would pull it once with no retry, so a pull that the registry fails is tried again. It
// fails the test with the script's output when no pull succeeds.
export async function pullPinnedImage(image: string, options: RunOptions = {}): Promise<void> {
  await runChecked(buildPullImageArgv(image), options);
}
