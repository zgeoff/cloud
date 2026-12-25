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
  const errors = collectMessages(digest, 'error');

  if (errors.length > 0) {
    const reasons = collectMessages(digest, 'warning')
      .filter((message) => message.startsWith(unreachableCluster))
      .map((message) => toUnreachableReason(message.slice(unreachableCluster.length)));

    options.printErr(
      [
        ...[...new Set(reasons)].map((reason) => `preview warning: ${reason}\n`),
        ...errors.map((message) => `preview error: ${message}\n`),
      ].join(''),
    );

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

// pulumi-kubernetes's warning beside each resource it can't read, which gives the reason that its
// error leaves out: a failed dial, a kubeconfig it can't parse or a refused credential
const unreachableCluster = 'warning: configured Kubernetes cluster is unreachable: ';

function collectMessages(digest: unknown, severity: 'error' | 'warning'): string[] {
  const diagnostics = findJSONField(digest, 'diagnostics');

  if (!Array.isArray(diagnostics)) {
    return [];
  }

  return diagnostics
    .filter((diagnostic: unknown) => findJSONField(diagnostic, 'severity') === severity)
    .map((diagnostic: unknown) => String(findJSONField(diagnostic, 'message')).trim());
}

// A reason can quote what the API server answered, which the public log must not show, so only a
// failed dial keeps its text: the server's origin and Go's network error hold no secret.
const failedDial =
  /^unable to load schema information from the API server: Get "(?<origin>https:\/\/[\w.:[\]-]+)\/[^"]*": (?<dial>dial tcp(?: [\w.:[\]-]+)?: (?:lookup [\w.-]+(?: on [\w.:[\]-]+)?: no such host|connect: (?:connection refused|no route to host|network is unreachable)|i\/o timeout))$/u;

function toUnreachableReason(reason: string): string {
  const dial = failedDial.exec(reason)?.groups;

  if (dial !== undefined) {
    return `the Kubernetes provider could not reach ${dial['origin']}: ${dial['dial']}`;
  }

  if (reason.startsWith('failed to parse kubeconfig')) {
    return 'the Kubernetes provider could not parse its kubeconfig';
  }

  if (reason.startsWith('unable to load Kubernetes client configuration')) {
    return 'the Kubernetes provider could not load a client configuration from its kubeconfig';
  }

  return 'the Kubernetes provider could not load the API server’s schema';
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
