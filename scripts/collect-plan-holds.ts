import { findJSONField } from './find-json-field.ts';

export type PlanHolds =
  | { readonly kind: 'holds'; readonly holds: readonly string[] }
  | { readonly kind: 'malformed'; readonly reason: string };

// a refresh writes only what it read into the state, and a read is a data source
const unchangedOps = new Set(['same', 'read', 'refresh']);

// Pulumi's Acl replaces the whole tailnet policy file, so the owner reviews its diff first
const tailnetPolicyType = 'tailscale:index/acl:Acl';

export function collectPlanHolds(digest: unknown): PlanHolds {
  const steps: unknown = findJSONField(digest, 'steps');

  if (!Array.isArray(steps)) {
    return { kind: 'malformed', reason: 'the plan lists no steps' };
  }

  const planSteps: readonly unknown[] = steps;
  const holds: string[] = [];

  for (const step of planSteps) {
    const op = findJSONField(step, 'op');
    const urn = findJSONField(step, 'urn');

    if (typeof op !== 'string' || op === '' || typeof urn !== 'string' || getURNType(urn) === '') {
      return {
        kind: 'malformed',
        reason: 'the plan holds a step without an op or a URN',
      };
    }

    if (!unchangedOps.has(op) && getURNType(urn) === tailnetPolicyType) {
      holds.push(`${op} of the tailnet policy ${urn}`);
    }
  }

  return { kind: 'holds', holds };
}

function getURNType(urn: string): string {
  const prefix = 'urn:pulumi:';

  if (!urn.startsWith(prefix)) {
    return '';
  }

  const [stack, project, qualifiedType, name, ...nameParts] = urn.slice(prefix.length).split('::');

  // The resource name may start with ::.
  if (
    (stack ?? '') === '' ||
    (project ?? '') === '' ||
    ((name ?? '') === '' && nameParts.length === 0)
  ) {
    return '';
  }

  return qualifiedType?.split('$').at(-1) ?? '';
}
