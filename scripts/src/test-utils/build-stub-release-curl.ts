import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { StubAnswer, StubCall, StubHandler } from './build-stub-runner.ts';

// Serves one folder as Pulumi's releases. A missing file answers as curl 8.5.0 did for an HTTP 404
// with -f against the npm registry, 2026-10-13; get.pulumi.com's status is not checked.
export function buildStubReleaseCurl(served: string): StubHandler {
  const answerCall: StubHandler = (call) =>
    call.argv[0] === 'curl' ? readRelease(served, call) : undefined;

  return answerCall;
}

const base = 'https://get.pulumi.com/releases/sdk/';
const retryFlags = '--retry 4 --retry-connrefused --max-time 90';

async function readRelease(served: string, call: StubCall): Promise<StubAnswer> {
  const [, flag, ...rest] = call.argv;
  const url = rest.at(-1) ?? '';
  const name = url.slice(base.length);

  const isKnownCall =
    rest.length === 6 && rest.slice(0, 5).join(' ') === retryFlags && url.startsWith(base);

  if (!isKnownCall || (flag !== '-fsSL' && flag !== '-fsSLO')) {
    return { exitCode: 97, stderr: `unexpected: ${JSON.stringify(call.argv)}\n` };
  }

  const file = Bun.file(join(served, name));

  const isServed = await file.exists();

  if (!isServed) {
    return { exitCode: 22, stderr: 'curl: (22) The requested URL returned error: 404\n' };
  }

  if (flag === '-fsSLO') {
    await copyFile(join(served, name), join(call.options.cwd ?? '', name));

    return {};
  }

  const text = await file.text();

  return { stdout: text };
}
