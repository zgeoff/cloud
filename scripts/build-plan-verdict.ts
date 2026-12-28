import { match } from 'ts-pattern';
import { z } from 'zod';
import { collectPlanHolds } from './collect-plan-holds.ts';

// pulumi-kubernetes's warning beside each resource it can't read, which gives the reason that its
// error leaves out: a failed dial, a kubeconfig it can't parse or a refused credential
const unreachableCluster = 'warning: configured Kubernetes cluster is unreachable: ';

// what the guard prints on each stream, and the code it exits with
export interface PlanVerdict {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

// each message that `pulumi preview --json` printed, which leaves out the key of an empty message
const previewDiagnostic = z.object({ message: z.string().default(''), severity: z.string() });
const previewDiagnostics = z.object({ diagnostics: z.array(previewDiagnostic).optional() });

export function buildPlanVerdict(digest: unknown): PlanVerdict {
  const parsed = previewDiagnostics.safeParse(digest);

  if (!parsed.success) {
    return {
      exitCode: 1,
      stdout: '',
      stderr:
        'check-prod-plan: the preview holds a diagnostic without a severity or with a message that is not text\n',
    };
  }

  const diagnostics = parsed.data.diagnostics ?? [];

  const pickMessages = (severity: 'error' | 'warning') =>
    diagnostics
      .filter((diagnostic) => diagnostic.severity === severity)
      .map((diagnostic) => diagnostic.message.trim());

  const errors = pickMessages('error');

  if (errors.length > 0) {
    const reasons = pickMessages('warning')
      .filter((message) => message.startsWith(unreachableCluster))
      .map((message) => toUnreachableReason(message.slice(unreachableCluster.length)));

    return {
      exitCode: 1,
      stdout: '',
      stderr: [
        ...[...new Set(reasons)].map((reason) => `preview warning: ${reason}\n`),
        ...errors.map((message) => `preview error: ${message}\n`),
      ].join(''),
    };
  }

  return match(collectPlanHolds(digest))
    .with({ kind: 'malformed' }, (plan) => ({
      exitCode: 1,
      stdout: '',
      stderr: `check-prod-plan: ${plan.reason}\n`,
    }))
    .with({ kind: 'holds' }, (plan) => {
      if (plan.holds.length === 0) {
        return {
          exitCode: 0,
          stdout:
            'apply: the plan changes no tailnet policy, and deletes or replaces no namespace or Kubernetes provider\n',
          stderr: '',
        };
      }

      // never print a resource's state here: the job's log is public
      return {
        exitCode: 3,
        stdout: plan.holds.map((hold) => `hold: ${hold}\n`).join(''),
        stderr: '',
      };
    })
    .exhaustive();
}

// A reason can quote what the API server answered, which the public log must not show, so only a
// failed dial keeps its text: the server's origin and Go's network error hold no secret.
const failedDial =
  /^unable to load schema information from the API server: Get "(?<origin>https:\/\/[\w.:[\]-]+)\/[^"]*": (?<dial>dial tcp(?: [\w.:[\]-]+)?: (?:lookup [\w.-]+(?: on [\w.:[\]-]+)?: (?:no such host|i\/o timeout)|connect: (?:connection refused|no route to host|network is unreachable)|i\/o timeout))$/u;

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
