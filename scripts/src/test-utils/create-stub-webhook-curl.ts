import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';
import type { StubBin } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

export interface StubWebhookCurlOptions {
  // The HTTP error the webhook answers, 400 or above; unset: it takes the post.
  readonly errorStatus?: number;
}

// Stands in for curl as the alert scripts post to a Discord webhook. The URL is in a --config file
// that only the script's own process can open, so `curl` reads it and hands the call to
// `webhook-curl`, whose log holds the file's text in place of its path, and the posted body.
export function createStubWebhookCurl(
  directory: string,
  options: StubWebhookCurlOptions = {},
): StubBin {
  // curl -fsS on an HTTP error answer, after curl.se/docs/manpage.html (read 2026-10-14)
  const failure =
    options.errorStatus === undefined
      ? {}
      : {
          exitCode: 22,
          stderr: `curl: (22) The requested URL returned error: ${options.errorStatus}\n`,
        };

  const recorder = createStubBin(directory, 'webhook-curl', {
    answers: [{ args: [], ...failure }],
    recordStdin: true,
  });

  const curl = join(directory, 'curl');

  writeFileSync(
    curl,
    [
      '#!/bin/bash',
      'args=("$@")',
      '[ "$2" != --config ] || args[2]="$(/bin/cat "$3")"',
      `exec ${toShellArg(recorder.path)} "\${args[@]}"`,
      '',
    ].join('\n'),
  );

  chmodSync(curl, 0o755);

  return recorder;
}
