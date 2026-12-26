import type { GrafanaRuleCase } from './types.ts';

const cloud = { acts: 'agent', repo: 'zgeoff/cloud' };
const nixieRepo = { acts: 'agent', repo: 'zgeoff/nixie' };

// The promtool cases of the services rules, for the daemons and the nixie URL that the Grafana
// rule cases build the rules with.
export const servicesRuleCases: readonly GrafanaRuleCase[] = [
  {
    rule: 'ATCDaemonUnreachableGeoffcloudOvh',
    outcome: 'fires',
    behaviour: "fires for geoffcloud-ovh's daemon, for an agent, when no probe reports it",
    series: [{ series: 'probe_success{target="atc-daemon-home-pc"}', values: '1x20' }],
    evalTime: '6m',
    alerts: [
      {
        labels: { target: 'atc-daemon', ...cloud },
        annotations: {
          summary: "atc's daemon at 100.69.47.33:8415 is unreachable from the cluster",
        },
      },
    ],
  },
  {
    rule: 'ATCDaemonUnreachableGeoffcloudOvh',
    outcome: 'clears',
    behaviour: "stays quiet while geoffcloud-ovh's daemon answers",
    series: [{ series: 'probe_success{target="atc-daemon"}', values: '1x20' }],
    evalTime: '6m',
    alerts: [],
  },
  {
    rule: 'ATCDaemonUnreachableHomePc',
    outcome: 'fires',
    behaviour: "fires for the home PC's daemon, for nobody, when its probe fails",
    series: [{ series: 'probe_success{target="atc-daemon-home-pc"}', values: '0x20' }],
    evalTime: '6m',
    alerts: [
      {
        labels: { target: 'atc-daemon-home-pc', acts: 'none', repo: 'zgeoff/cloud' },
        annotations: {
          summary: "atc's daemon at 100.67.122.120:8415 is unreachable from the cluster",
        },
      },
    ],
  },
  {
    rule: 'ATCDaemonUnreachableHomePc',
    outcome: 'clears',
    behaviour: "stays quiet while the home PC's daemon answers",
    series: [{ series: 'probe_success{target="atc-daemon-home-pc"}', values: '1x20' }],
    evalTime: '6m',
    alerts: [],
  },

  {
    rule: 'NixieTurnsFailing',
    outcome: 'fires',
    behaviour: 'fires when the turns probe measures a failing body',
    series: [{ series: 'probe_success{target="nixie-turns"}', values: '0x20' }],
    evalTime: '6m',
    alerts: [
      {
        labels: { target: 'nixie-turns', ...nixieRepo },
        annotations: {
          summary:
            "nixie's turns keep failing, or http://nixie.example.invalid/health/ready does not report them passing",
        },
      },
    ],
  },
  {
    rule: 'NixieTurnsFailing',
    outcome: 'clears',
    behaviour: 'stays quiet while the turns probe passes',
    series: [{ series: 'probe_success{target="nixie-turns"}', values: '1x20' }],
    evalTime: '6m',
    alerts: [],
  },
  {
    rule: 'NixieDegraded',
    outcome: 'fires',
    behaviour: 'fires when the status probe measures a degraded body for 15 minutes',
    series: [{ series: 'probe_success{target="nixie-status"}', values: '0x30' }],
    evalTime: '16m',
    alerts: [
      {
        labels: { target: 'nixie-status', ...nixieRepo },
        annotations: {
          summary:
            'nixie at http://nixie.example.invalid/health/ready reports degraded or unready, or does not answer',
        },
      },
    ],
  },
  {
    rule: 'NixieDegraded',
    outcome: 'clears',
    behaviour: 'stays quiet while nixie reports ready',
    series: [{ series: 'probe_success{target="nixie-status"}', values: '1x30' }],
    evalTime: '16m',
    alerts: [],
  },
  {
    rule: 'NixieDefinitionsStale',
    outcome: 'fires',
    behaviour: 'fires when git-sync has failed every fetch since it started',
    series: [
      {
        series:
          'git_sync_count_total{namespace="nixie", pod="nixie-0", container="git-sync", status="error"}',
        values: '1+1x20',
      },
    ],
    evalTime: '6m',
    alerts: [
      {
        labels: { namespace: 'nixie', container: 'git-sync', ...cloud },
        annotations: {
          summary:
            "nixie's git-sync reports no good fetch of the definitions in the last 10 minutes",
        },
      },
    ],
  },
  {
    rule: 'NixieDefinitionsStale',
    outcome: 'fires',
    behaviour: 'fires within 15 minutes of the last good fetch',
    series: [
      {
        series:
          'git_sync_count_total{namespace="nixie", pod="nixie-0", container="git-sync", status="noop"}',
        values: '0+1x30 30x30',
      },
    ],
    evalTime: '45m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary:
            "nixie's git-sync reports no good fetch of the definitions in the last 10 minutes",
        },
      },
    ],
  },
  {
    rule: 'NixieDefinitionsStale',
    outcome: 'clears',
    behaviour: 'stays quiet while git-sync fetches each minute between failed fetches',
    series: [
      {
        series:
          'git_sync_count_total{namespace="nixie", pod="nixie-0", container="git-sync", status="noop"}',
        values: '0+1x60',
      },
      {
        series:
          'git_sync_count_total{namespace="nixie", pod="nixie-0", container="git-sync", status="error"}',
        values: '0+1x60',
      },
    ],
    evalTime: '50m',
    alerts: [],
  },
];
