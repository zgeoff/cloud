import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toShellArg } from '../../to-shell-arg.ts';

export interface StubImpPodmanAnswer {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

const mintCall = [
  'exec',
  'imp-host',
  'impz',
  'tokens',
  'create',
  'atc-cloud',
  '--scope',
  'manage',
  '--imps',
  'harness-*',
  '--grantable',
  'glm,claude-setup-token,github-imp-agents,linear-imp-agents,op-connect,pepys-telemetry,gh-read,gh-build,codex-chatgpt,files-upload,stickybeak',
  '--human',
];

export async function createStubImpPodman(
  bin: string,
  answer: Readonly<StubImpPodmanAnswer>,
  call: readonly string[] = mintCall,
): Promise<string> {
  const path = join(bin, 'podman');
  const expected = JSON.stringify(['podman', ...call]);

  // impz 9.0.0's `tokens create --human` prints the new secret alone on stdout, after a notice on
  // stderr, and a refused call exits 1 (apps/cli/src/commands/tokens-command.ts and
  // cli/print-failure.ts in zgeoff/impz)
  const script = `#!/usr/bin/env bash
argv="$(printf '%s\\0' podman "$@" | jq -cRs 'split("\\u0000")[:-1]')"
printf '%s\\n' "$argv" >> ${toShellArg(join(bin, 'podman-calls'))}
jq -cn '{IMP_TOKEN: env.IMP_TOKEN, IMP_URL: env.IMP_URL}' >> ${toShellArg(join(bin, 'podman-env'))}
if [ "$argv" != ${toShellArg(expected)} ]; then
  echo "unexpected: $*" >&2
  exit 97
fi
printf '%s' ${toShellArg(answer.stdout)}
printf '%s' ${toShellArg(answer.stderr)} >&2
exit ${answer.exitCode}
`;

  await writeFile(path, script, { mode: 0o755 });

  return path;
}
