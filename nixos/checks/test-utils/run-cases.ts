// The runner of the NixOS checks' cases: `bun test` runs this file in a check's derivation, with
// CASES_FILE naming the JSON that render-cases.nix renders. It imports only bun:test and node:*,
// because a derivation has no node_modules.
import { test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface Case {
  title: string;
  script: string;
}

interface CaseData {
  limitSeconds: number;
  sources: string[];
  cases: Case[];
}

interface CaseExit {
  status: number | NodeJS.Signals | null;
  timedOut: boolean;
}

const data = readCaseData(process.env['CASES_FILE']);

// past the runner's own limit, so the runner kills a hung case and prints its output first
const testLimitMs = (data.limitSeconds + 30) * 1000;

for (const testCase of data.cases) {
  test(testCase.title, () => runCase(testCase, data), testLimitMs);
}

function readCaseData(path: string | undefined): CaseData {
  if (path === undefined) {
    throw new Error('CASES_FILE names no file of cases');
  }

  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));

  if (!isCaseData(parsed)) {
    throw new Error(`${path} holds no cases as render-cases.nix renders them`);
  }

  return parsed;
}

function isCaseData(value: unknown): value is CaseData {
  return (
    typeof value === 'object' &&
    value !== null &&
    'limitSeconds' in value &&
    typeof value.limitSeconds === 'number' &&
    'sources' in value &&
    Array.isArray(value.sources) &&
    value.sources.every((source) => typeof source === 'string') &&
    'cases' in value &&
    Array.isArray(value.cases) &&
    value.cases.every((testCase) => isCase(testCase))
  );
}

function isCase(value: unknown): value is Case {
  return (
    typeof value === 'object' &&
    value !== null &&
    'title' in value &&
    typeof value.title === 'string' &&
    'script' in value &&
    typeof value.script === 'string'
  );
}

async function runCase(testCase: Case, caseData: CaseData): Promise<void> {
  // the script and its output sit beside the case's directory, so that directory starts empty
  const root = mkdtempSync(join(tmpdir(), 'case-'));

  try {
    const directory = join(root, 'work');
    const scriptPath = join(root, 'case.sh');
    const outputPath = join(root, 'output');

    mkdirSync(directory);
    writeFileSync(scriptPath, buildCaseScript(testCase.script, caseData.sources));

    const exit = await runScript(scriptPath, directory, outputPath, caseData.limitSeconds);

    if (exit.status !== 0 || exit.timedOut) {
      process.stderr.write(readFileSync(outputPath, 'utf8'));

      const reason = exit.timedOut
        ? `the case ran past its limit of ${caseData.limitSeconds} s`
        : `the case's script exited with ${exit.status}`;

      throw new Error(reason);
    }
  } finally {
    removeCaseRoot(root);
  }
}

function buildCaseScript(script: string, sources: readonly string[]): string {
  // the ERR trap prints the script's line that ended the case, which a bare test or grep would not
  return [
    'set -e',
    ...sources.map((source) => `source '${source}'`),
    'set -uo pipefail',
    `trap 'echo "failed at line $LINENO: $(sed -n "\${LINENO}p" "$0")" >&2' ERR`,
    script,
    '',
  ].join('\n');
}

async function runScript(
  scriptPath: string,
  directory: string,
  outputPath: string,
  limitSeconds: number,
): Promise<CaseExit> {
  // a file, never a pipe: a process the case leaves running would hold a pipe open
  const output = openSync(outputPath, 'a');
  const { CASES_FILE: _casesFile, NODE_ENV: _nodeEnv, ...env } = process.env;

  // detached puts the case in a process group of its own, which one kill ends whole
  const child = spawn('bash', [scriptPath], {
    cwd: directory,
    env,
    detached: true,
    stdio: ['ignore', output, output],
  });

  closeSync(output);

  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;

    removeProcessGroup(child.pid);
  }, limitSeconds * 1000);

  const status = await new Promise<CaseExit['status']>((resolve, reject) => {
    child.once('error', reject);

    child.once('exit', (code, signal) => {
      resolve(code ?? signal);
    });
  });

  clearTimeout(timer);
  removeProcessGroup(child.pid);

  return { status, timedOut };
}

function removeProcessGroup(pid: number | undefined): void {
  if (pid === undefined) {
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    // the group is already empty
    if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) {
      throw error;
    }
  }
}

function removeCaseRoot(root: string): void {
  // a case may leave read-only folders, whose entries no rm removes until they are writable
  spawnSync('chmod', ['-R', 'u+rwX', root]);
  rmSync(root, { recursive: true, force: true });
}
