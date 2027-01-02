import { topology } from '@zgeoff/cloud-topology';
import type { ATCDaemonEndpoint } from '../inputs/index.ts';
import { defineRule } from './define-rule.ts';
import { nixieProbeTargets } from './nixie-probe-targets.ts';
import { toATCDaemonProbeTarget } from './to-atc-daemon-probe-target.ts';
import { toMissingAsZero } from './to-missing-as-zero.ts';
import type { WatchedRule } from './types.ts';

interface ServicesRuleInputs {
  readonly atcDaemons?: readonly ATCDaemonEndpoint[] | undefined;
  readonly nixieReadinessURL?: string | undefined;
}

// The services the cluster runs and probes: atc's daemons and nixie.
export function buildServicesRules(inputs: ServicesRuleInputs): readonly WatchedRule[] {
  return [
    ...(inputs.atcDaemons ?? []).map((daemon) => buildATCDaemonRule(daemon)),
    ...(inputs.nixieReadinessURL === undefined ? [] : buildNixieRules(inputs.nixieReadinessURL)),
  ];
}

function buildATCDaemonRule(daemon: ATCDaemonEndpoint): WatchedRule {
  const journalHost = [
    { address: topology.tailnet.nodes.geoffcloud.address, name: 'geoffcloud-ovh' },
    { address: topology.tailnet.nodes.geoffcloudHome.address, name: 'geoffcloud-home' },
  ].find((host) => daemon.address.startsWith(`${host.address}:`));

  const series = `probe_success{target="${toATCDaemonProbeTarget(daemon.name)}"}`;

  return defineRule({
    name: `ATCDaemonUnreachable${toPascalCase(daemon.name)}`,
    folder: 'services',
    query: toMissingAsZero(series),
    threshold: { op: '<', value: 1 },
    for: '5m',
    noData: 'alerting',

    acts: daemon.acts,
    repo: 'zgeoff/cloud',
    target: `atc's daemon at ${daemon.address} answers the cluster's probe`,
    summary: `atc's daemon at ${daemon.address} is unreachable from the cluster`,
    impact: `Sessions on the ${daemon.name} daemon can't start or reach their agents.`,
    firstStep: `Check that the atc daemon runs on ${daemon.name} and that the tailnet reaches ${daemon.address}.`,
    dashboard: 'General / Prometheus / Overview / Targets',
    ...(journalHost === undefined
      ? {}
      : { logQuery: `{job="journal", host="${journalHost.name}", unit=~"atc.*"}` }),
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
  const availability = `probe_success{target="${nixieProbeTargets.availability}"}`;
  const status = `probe_success{target="${nixieProbeTargets.status}"}`;
  const logQuery = '{namespace="nixie",container="nixie"}';

  return [
    defineRule({
      name: 'NixieUnavailable',
      folder: 'services',
      query: `max by (target) (${toMissingAsZero(availability)})`,
      threshold: { op: '<', value: 1 },
      for: '5m',
      noData: 'alerting',
      acts: 'agent',
      repo: 'zgeoff/nixie',
      target: `${readinessURL} reports ready or degraded`,
      summary: `nixie at ${readinessURL} is unready or unreachable`,
      impact: 'Agents that run through nixie get no answers.',
      firstStep: `Check ${readinessURL} and the nixie pod logs.`,
      dashboard: 'General / Kubernetes / Compute Resources / Workload / CPU Usage',
      logQuery,
      clears: 'The availability probe passes.',
    }),

    // A failing dependency leaves the pod ready. The 15-minute hold keeps a dependency that is slow
    // for a few minutes on a busy host quiet.
    defineRule({
      name: 'NixieDegraded',
      folder: 'services',

      // Keep a value during outages so noData cannot duplicate the critical alert.
      query: `(${toMissingAsZero(status)} + (1 - scalar(max(${toMissingAsZero(availability)}))))`,
      threshold: { op: '<', value: 1 },
      for: '15m',
      noData: 'alerting',
      acts: 'agent',
      repo: 'zgeoff/nixie',
      target: `${readinessURL} reports nixie ready`,
      summary: `nixie at ${readinessURL} reports degraded health or the status probe is missing`,
      impact: 'A dependency or the service itself is failing.',
      firstStep: `Check ${readinessURL} and the nixie pod logs for the failing dependency.`,
      dashboard: 'General / Kubernetes / Compute Resources / Workload / CPU Usage',
      logQuery,
      clears: 'nixie reports ready or the availability probe stops passing.',
    }),
  ];
}
