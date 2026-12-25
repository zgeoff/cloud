import { findJSONField } from './find-json-field.ts';

export type PlanHolds =
  | { readonly kind: 'holds'; readonly holds: readonly string[] }
  | { readonly kind: 'malformed'; readonly reason: string };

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

    const held = findHeldResource(op, getURNType(urn));

    if (held !== undefined) {
      holds.push(`${op} of ${held} ${urn}`);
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

// Pulumi's Acl replaces the whole tailnet policy file, so the owner reviews its diff first
const tailnetPolicyType = 'tailscale:index/acl:Acl';

// a refresh writes only what it read into the state, and a read is a data source
const unchangedOps = new Set(['same', 'read', 'refresh']);

// the ops that keep an existing object; any other, one this guard does not know included, holds
const keepingOps = new Set([...unchangedOps, 'create', 'update', 'import']);

// a replacement of the Kubernetes provider replaces every resource under it, and a deleted namespace
// takes its workloads and volume claims with it, so the owner reviews either first
const clusterTypes = new Map([
  ['pulumi:providers:kubernetes', 'the Kubernetes provider'],
  ['kubernetes:core/v1:Namespace', 'the namespace'],
]);

// what the owner reviews before the op runs on a resource of the type, or nothing
function findHeldResource(op: string, type: string): string | undefined {
  if (type === tailnetPolicyType) {
    return unchangedOps.has(op) ? undefined : 'the tailnet policy';
  }

  return keepingOps.has(op) ? undefined : clusterTypes.get(type);
}
