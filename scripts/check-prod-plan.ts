import { readFile } from 'node:fs/promises';
import { match } from 'ts-pattern';
import { collectPlanHolds } from './collect-plan-holds.ts';
import { findJSONField } from './find-json-field.ts';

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

  return printVerdict(digest, options);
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

function printVerdict(digest: unknown, options: Readonly<CheckProdPlanOptions>): number {
  const errors = collectErrorMessages(digest);

  if (errors.length > 0) {
    options.printErr(errors.map((message) => `preview error: ${message}\n`).join(''));

    return 1;
  }

  return match(collectPlanHolds(digest))
    .with({ kind: 'malformed' }, (plan) => {
      options.printErr(`check-prod-plan: ${plan.reason}\n`);

      return 1;
    })
    .with({ kind: 'holds' }, (plan) => {
      if (plan.holds.length === 0) {
        options.printOut(
          'apply: the plan changes no tailnet policy, and deletes or replaces no namespace or Kubernetes provider\n',
        );

        return 0;
      }

      // never print a resource's state here: the job's log is public
      options.printOut(plan.holds.map((hold) => `hold: ${hold}\n`).join(''));

      return 3;
    })
    .exhaustive();
}

function collectErrorMessages(digest: unknown): string[] {
  const diagnostics = findJSONField(digest, 'diagnostics');

  if (!Array.isArray(diagnostics)) {
    return [];
  }

  return diagnostics
    .filter((diagnostic: unknown) => findJSONField(diagnostic, 'severity') === 'error')
    .map((diagnostic: unknown) => String(findJSONField(diagnostic, 'message')).trim());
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
