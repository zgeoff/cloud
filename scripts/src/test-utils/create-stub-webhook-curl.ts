import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';
import type { StubBin } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

export interface StubWebhookCurlOptions {
  // The HTTP error the webhook answers, 400 or above; unset: it takes the post.
  readonly errorStatus?: number;
}

// Stands in for the alert scripts' curl, whose --config file only the script's own process can open:
// `curl` hands its text to `webhook-curl`, which logs it with the posted body. A call of any other
// shape reaches the log behind `refused`, and exits 97.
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
    // a refused call starts with `refused`, so it matches no answer and exits 97
    answers: [{ args: ['-fsS', '--config'], ...failure }],
    recordStdin: true,
  });

  const curl = join(directory, 'curl');

  writeFileSync(
    curl,
    [
      '#!/bin/bash',
      'args=("$@")',
      'if [ "$#" = 7 ] && [ "$1" = -fsS ] && [ "$2" = --config ] && [ "$4" = -H ] && [ "$5" = "Content-Type: application/json" ] && [ "$6" = --data ] && [ "$7" = @- ]; then',
      '  url="$(/bin/cat "$3")"',
      '  args[2]="$url"',
      String.raw`  [[ "$url" =~ ^url\ =\ \"https://[^\"]*\"$ ]] || args=(refused "$@")`,
      'else',
      '  args=(refused "$@")',
      'fi',
      `exec ${toShellArg(recorder.path)} "\${args[@]}"`,
      '',
    ].join('\n'),
  );

  chmodSync(curl, 0o755);

  return recorder;
}
