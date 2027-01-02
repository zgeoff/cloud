import { topology } from '@zgeoff/cloud-topology';
import { alertHost } from './alert-host.ts';
import { defineRule } from './define-rule.ts';
import { impHealthProbeTarget } from './imp-health-probe-target.ts';
import { impdLogStream } from './impd-log-stream.ts';
import { toAgeSeconds } from './to-age-seconds.ts';
import { toHostAgeSeconds } from './to-host-age-seconds.ts';
import { toMissingAsZero } from './to-missing-as-zero.ts';
import type { WatchedRule } from './types.ts';

const impHealthSeries = `probe_success{target="${impHealthProbeTarget}"}`;

// The host's own faults: its timers, which write to node-exporter's textfile folder, impd, and the
// node itself.
export const hostRules: readonly WatchedRule[] = [
  // written each minute by nixos/modules/impd-local-health.nix
  defineRule({
    name: 'ImpdLocalHealthDown',
    folder: 'host',
    query: 'impd_local_health_up',
    threshold: { op: '<', value: 1 },
    for: '2m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: `impd answers its loopback health check on ${alertHost} each minute`,
    summary: `impd fails its loopback health check on ${alertHost}`,
    impact: 'impd may not serve imps, sign-ins or boot requests on the host.',
    firstStep: `Read impd-local-health's journal and impd's own on ${alertHost}, and check the loopback response. The cluster probes only OVH.`,
    dashboard: 'General / imp / impd errors and warnings',
    logQuery: `{job="journal", host="${alertHost}", unit="impd-local-health.service"}`,
    clears: 'The loopback check passes for 2 minutes.',
  }),
  defineRule({
    name: 'ImpdLocalHealthStale',
    folder: 'host',
    query: toHostAgeSeconds('impd_local_health_last_check_timestamp_seconds'),
    threshold: { op: '>', value: 300 },
    for: '2m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'the impd loopback check reports each minute, so 5 minutes is five missed checks',
    summary:
      'the impd loopback check{{ with $labels.host }} on {{ . }}{{ end }} last reported {{ humanizeDuration $value }} ago',
    impact: 'Nothing watches impd from the host itself, so a loopback fault goes unseen.',
    firstStep: `Check that the impd-local-health timer runs on ${alertHost}, and that node-exporter reads its textfile folder.`,
    dashboard: 'General / Node Exporter / Nodes / Memory',
    logQuery: `{job="journal", host="${alertHost}", unit="impd-local-health.service"}`,
    clears: 'The check writes its metric again.',
  }),

  // written hourly by nixos/modules/host-build-lag.nix
  defineRule({
    name: 'HostBehindLatestBuild',
    folder: 'host',
    query: 'host_build_lag_seconds',
    threshold: { op: '>', value: 86_400 },
    for: '15m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'geoffcloud-ovh runs the latest green main build of each part within 24 hours',
    summary:
      'geoffcloud-ovh has run an older {{ $labels.part }} than the latest green main build for {{ humanizeDuration $value }}',
    impact: 'Fixes merged to main have not reached the host.',
    firstStep:
      'Read the last switch-host run of the Host workflow. When it held the switch, ask the owner through the item to clear the hold; otherwise fix what failed it, as the host switch runbook says.',
    dashboard: 'General / Node Exporter / Nodes / CPU',
    logQuery: `{job="journal", host="${alertHost}", unit="host-build-lag.service"}`,
    clears: 'A switch brings the host to the latest green build.',
    runbook: 'docs/runbooks/host-switches.md',
  }),
  defineRule({
    name: 'HostBuildLagStale',
    folder: 'host',
    query: toAgeSeconds('host_build_lag_last_check_timestamp_seconds'),
    threshold: { op: '>', value: 10_800 },
    for: '5m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'the host build lag check runs hourly, so 3 hours is three missed checks',
    summary: 'the host build lag check last reported {{ humanizeDuration $value }} ago',
    impact: 'Nothing tells whether the host has fallen behind main.',
    firstStep: "Read the host-build-lag unit's journal on geoffcloud-ovh and fix why it fails.",
    dashboard: 'General / Node Exporter / Nodes / CPU',
    logQuery: `{job="journal", host="${alertHost}", unit="host-build-lag.service"}`,
    clears: 'The check writes its metric again.',
  }),

  // written by nixos/modules/boxxy-skills.nix after each run that updated every folder, every 10
  // minutes, so an hour is six missed or failed runs
  defineRule({
    name: 'BoxxySkillsStale',
    folder: 'host',
    query: toHostAgeSeconds('boxxy_skills_last_success_timestamp_seconds'),
    threshold: { op: '>', value: 3600 },
    for: '5m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'the skills folders update every 10 minutes, so an hour is six missed runs',
    summary: `the skills folders on ${alertHost} last updated {{ humanizeDuration $value }} ago`,
    impact: 'A new skills pin can fail to start its agent sessions.',
    firstStep: `Read the boxxy-skills unit's journal on ${alertHost} and fix why it fails.`,
    dashboard: 'General / Node Exporter / Nodes / CPU',
    logQuery: `{job="journal", host="${alertHost}", unit="boxxy-skills.service"}`,
    clears: 'A run updates every folder.',
    runbook: 'docs/runbooks/boxxy.md',
  }),

  // A failed TLS check or a body without "ready": true fails the probe too.
  defineRule({
    name: 'ImpHealthUnreachable',
    folder: 'host',
    query: toMissingAsZero(impHealthSeries),
    threshold: { op: '<', value: 1 },
    for: '5m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: `https://${topology.imp.apiHost}/health answers ready over the tailnet`,
    summary: `https://${topology.imp.apiHost}/health fails from the cluster over the tailnet`,
    impact: 'Clients and imps cannot reach impd.',
    firstStep:
      'Check whether ImpdLocalHealthDown fires too: when it does, impd is down; when it does not, read the tailnet route and the certificate.',
    dashboard: 'General / imp / impd errors and warnings',
    logQuery: impdLogStream,
    clears: 'The probe passes.',
  }),

  // The chart's rule fires on the fault rate alone, and each imp wake takes a burst of faults that
  // the ZFS cache serves, so this one needs a memory or IO stall beside the faults.
  defineRule({
    name: 'NodeMemoryMajorPagesFaults',
    folder: 'host',
    query: [
      'rate(node_vmstat_pgmajfault{job="node-exporter"}[5m]) and on (instance)',
      '(rate(node_pressure_memory_waiting_seconds_total{job="node-exporter"}[5m]) > 0.1',
      'or rate(node_pressure_io_stalled_seconds_total{job="node-exporter"}[5m]) > 0.1)',
    ].join(' '),
    threshold: { op: '>', value: 500 },
    for: '5m',
    noData: 'ok',
    acts: 'none',
    target: 'under 500 major page faults a second while memory or IO stalls tasks',
    summary: `${alertHost} takes {{ $value | humanize }} major page faults a second while memory or IO stalls its tasks`,
    impact:
      'Tasks on the host wait on memory or disk; the symptom rules on nixie and imp say what slows.',
    firstStep: 'Read which cgroup holds the memory on the host CPU dashboard.',
    dashboard: 'General / Node Exporter / Nodes / Memory',
    clears: 'The fault rate or the stall drops for 5 minutes.',
  }),

  // the chart's NodeClockNotSynchronising, with its hold
  defineRule({
    name: 'NodeClockNotSynchronising',
    folder: 'host',
    query: [
      'min_over_time(node_timex_sync_status{job="node-exporter"}[5m])',
      'and on (instance) node_timex_maxerror_seconds{job="node-exporter"} >= 16',
    ].join(' '),
    threshold: { op: '<', value: 1 },
    for: '10m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: "the host's clock stays synchronised, with a maximum error under 16 seconds",
    summary: `${alertHost}'s clock has not synchronised for 5 minutes`,
    impact: 'Tokens, certificates and metrics with a skewed clock fail or mislead.',
    firstStep: `Read timesyncd's journal on ${alertHost} and check that it reaches its servers.`,
    dashboard: 'General / Node Exporter / Nodes / CPU',
    logQuery: `{job="journal", host="${alertHost}", unit="systemd-timesyncd.service"}`,
    clears: 'The clock synchronises.',
  }),
];
