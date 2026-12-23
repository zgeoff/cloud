import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toShellArg } from '../../to-shell-arg.ts';

export interface StubImpPodmanAnswer {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;

  // The exit code of `impz create --help`: 2, the default, from impz 9.0.0-rc.7, which has no such
  // command; 0 from the release after it; 125 from podman when imp-host is stopped.
  readonly helpExitCode?: 0 | 2 | 125;
}

const helpErrors = {
  0: '',
  2: 'impz: unknown command create (see impz --help)\n',
  125: 'Error: no container with name or ID "imp-host" found: no such container\n',
} as const;

const mintLimits = [
  'atc-cloud',
  '--scope',
  'manage',
  '--imps',
  'harness-*',
  '--grantable',
  'glm,claude-setup-token,github-imp-agents,linear-imp-agents,op-connect,pepys-telemetry,gh-read,gh-build,codex-chatgpt',
];

const mintCalls = {
  old: ['exec', 'imp-host', 'impz', 'token', 'new', ...mintLimits],
  next: ['exec', 'imp-host', 'impz', 'tokens', 'create', ...mintLimits, '--human'],
} as const;

export async function createStubImpPodman(
  bin: string,
  answer: Readonly<StubImpPodmanAnswer>,
  call: readonly string[] = answer.helpExitCode === 0 ? mintCalls.next : mintCalls.old,
): Promise<string> {
  const path = join(bin, 'podman');
  const helpExitCode = answer.helpExitCode ?? 2;
  const expected = JSON.stringify(['podman', ...call]);

  // imp 1.0.0 prints a new token's secret alone on stdout, after a notice on stderr, and exits 1
  // when it fails (packages/cli/src/commands/tokens.ts and run-action.ts at 4211437b)
  const script = `#!/usr/bin/env bash
argv="$(printf '%s\\0' podman "$@" | jq -cRs 'split("\\u0000")[:-1]')"
printf '%s\\n' "$argv" >> ${toShellArg(join(bin, 'podman-calls'))}
jq -cn '{IMP_TOKEN: env.IMP_TOKEN, IMP_URL: env.IMP_URL}' >> ${toShellArg(join(bin, 'podman-env'))}
if [[ "$*" == *' impz create --help' ]]; then
  printf '%s' ${toShellArg(helpErrors[helpExitCode])} >&2
  exit ${helpExitCode}
fi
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
