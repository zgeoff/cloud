import { readFile } from 'node:fs/promises';
import { buildPlanVerdict } from './build-plan-verdict.ts';

export interface CheckProdPlanOptions {
  readonly args: readonly string[];
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

const usage = 'usage: check-prod-plan.ts <preview digest>\n';

export async function checkProdPlan(options: Readonly<CheckProdPlanOptions>): Promise<number> {
  const [digestPath] = options.args;

  if (options.args.length !== 1 || digestPath === undefined) {
    options.printErr(usage);

    return 2;
  }

  const digest = await loadDigest(digestPath);

  if (digest === undefined) {
    options.printErr(`check-prod-plan: ${digestPath} holds no preview digest\n`);

    return 1;
  }

  const verdict = buildPlanVerdict(digest);

  if (verdict.stdout !== '') {
    options.printOut(verdict.stdout);
  }

  if (verdict.stderr !== '') {
    options.printErr(verdict.stderr);
  }

  return verdict.exitCode;
}

async function loadDigest(path: string): Promise<unknown> {
  const text = await readFile(path, 'utf8').catch(() => null);

  if (text === null) {
    return undefined;
  }

  try {
    const digest: unknown = JSON.parse(text);

    return digest;
  } catch {
    return undefined;
  }
}

if (import.meta.main) {
  process.exitCode = await checkProdPlan({
    args: process.argv.slice(2),
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
