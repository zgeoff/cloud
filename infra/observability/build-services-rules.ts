import type { ATCDaemonEndpoint } from '../inputs/index.ts';
import { nixieGitSyncNames } from '../shared/nixie-git-sync-names.ts';
import { defineRule } from './define-rule.ts';
import { nixieProbeTargets } from './nixie-probe-targets.ts';
import { toATCDaemonProbeTarget } from './to-atc-daemon-probe-target.ts';
import { toMissingAsZero } from './to-missing-as-zero.ts';
import type { WatchedRule } from './types.ts';

interface ServicesRuleInputs {
  readonly atcDaemons?: readonly ATCDaemonEndpoint[] | undefined;
  readonly nixieReadinessURL?: string | undefined;
  readonly nixieStopped?: boolean;
}

// The services the cluster runs and probes: atc's daemons and nixie.
export function buildServicesRules(inputs: ServicesRuleInputs): readonly WatchedRule[] {
  return [
    ...(inputs.atcDaemons ?? []).map((daemon) => buildATCDaemonRule(daemon)),
    ...(inputs.nixieReadinessURL === undefined || inputs.nixieStopped === true
      ? []
      : buildNixieRules(inputs.nixieReadinessURL)),
  ];
}

// until the daemon input names its acts value, a critical daemon reaches an agent, and a warning
// one, such as a PC that sleeps, reaches nobody
const actsBySeverity = {
  critical: 'agent',
  warning: 'none',
} as const satisfies Record<ATCDaemonEndpoint['alertSeverity'], WatchedRule['acts']>;

function buildATCDaemonRule(daemon: ATCDaemonEndpoint): WatchedRule {
  const series = `probe_success{target="${toATCDaemonProbeTarget(daemon.name)}"}`;

  return defineRule({
    name: `ATCDaemonUnreachable${toPascalCase(daemon.name)}`,
    folder: 'services',
    query: toMissingAsZero(series),
    threshold: { op: '<', value: 1 },
    for: '5m',
    noData: 'alerting',

    acts: actsBySeverity[daemon.alertSeverity],
    repo: 'zgeoff/cloud',
    target: `atc's daemon at ${daemon.address} answers the cluster's probe`,
    summary: `atc's daemon at ${daemon.address} is unreachable from the cluster`,
    impact: `Sessions on the ${daemon.name} daemon can't start or reach their agents.`,
    firstStep: `Check that the atc daemon runs on ${daemon.name} and that the tailnet reaches ${daemon.address}.`,
    dashboard: 'General / Prometheus / Overview / Targets',
    logQuery: '{job="journal", unit=~"atc.*"}',
    clears: 'The probe reaches the daemon for 5 minutes.',
    ownerIf: `${daemon.name} is off and needs the owner's hands to start it.`,
  });
}

function toPascalCase(name: string): string {
  return name
    .split(/[^A-Za-z0-9]+/u)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join('');
}

function buildNixieRules(readinessURL: string): readonly WatchedRule[] {
  const turns = `probe_success{target="${nixieProbeTargets.turns}"}`;
  const status = `probe_success{target="${nixieProbeTargets.status}"}`;
  const fetches = `git_sync_count_total{namespace="${nixieGitSyncNames.namespace}", container="${nixieGitSyncNames.container}", status=~"success|noop"}`;
  const logQuery = `{namespace="${nixieGitSyncNames.namespace}"}`;

  return [
    // Failing turns leave nixie's readiness status and pod ready.
    defineRule({
      name: 'NixieTurnsFailing',
      folder: 'services',
      query: toMissingAsZero(turns),
      threshold: { op: '<', value: 1 },
      for: '5m',
      noData: 'alerting',
      acts: 'agent',
      repo: 'zgeoff/nixie',
      target: `${readinessURL} reports nixie's turns passing`,
      summary: `nixie's turns keep failing, or ${readinessURL} does not report them passing`,
      impact: 'Agents that run through nixie get no answers.',
      firstStep: `Read the turns part of ${readinessURL}, then nixie's logs for the failing turns.`,
      dashboard: 'General / Kubernetes / Compute Resources / Workload / CPU Usage',
      logQuery,
      clears: 'The turns probe passes for 5 minutes.',
    }),

    // A failing dependency leaves the pod ready. The 15-minute hold keeps a dependency that is slow
    // for a few minutes on a busy host quiet.
    defineRule({
      name: 'NixieDegraded',
      folder: 'services',
      query: toMissingAsZero(status),
      threshold: { op: '<', value: 1 },
      for: '15m',
      noData: 'alerting',
      acts: 'agent',
      repo: 'zgeoff/nixie',
      target: `${readinessURL} reports nixie ready`,
      summary: `nixie at ${readinessURL} reports degraded or unready, or does not answer`,
      impact: 'A part of nixie, which its body names, fails, so some of its work fails.',
      firstStep: `Read ${readinessURL}, which names the part, and that part's logs.`,
      dashboard: 'General / Kubernetes / Compute Resources / Workload / CPU Usage',
      logQuery,
      clears: 'nixie reports ready for 15 minutes.',
    }),

    // git-sync retries a failed fetch and stays ready while nixie serves its last checkout.
    defineRule({
      name: 'NixieDefinitionsStale',
      folder: 'services',
      query: `sum(increase(${fetches}[10m])) or 0 * absent(${fetches})`,
      threshold: { op: '==', value: 0 },
      for: '5m',
      noData: 'alerting',
      acts: 'agent',
      repo: 'zgeoff/cloud',
      target: "nixie's git-sync fetches the definitions every minute",
      summary: "nixie's git-sync reports no good fetch of the definitions in the last 10 minutes",
      impact: 'nixie serves the checkout of its last good fetch, so new definitions do not land.',
      firstStep: "Read the git-sync container's logs for why its fetch fails.",
      dashboard: 'General / Kubernetes / Compute Resources / Workload / CPU Usage',
      logQuery: `{namespace="${nixieGitSyncNames.namespace}", container="${nixieGitSyncNames.container}"}`,
      clears: 'git-sync fetches the definitions.',
    }),
  ];
}
