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

  ...[
    {
      condition: 'both probes fail',
      series: [
        { series: 'probe_success{target="nixie-availability"}', values: '0x40' },
        { series: 'probe_success{target="nixie-status"}', values: '0x40' },
      ],
    },
    {
      condition: 'the failing probe disappears and returns every three minutes',
      series: [
        {
          series: 'probe_success{target="nixie-availability", instance="example:9115"}',
          values: '0 0 0 stale _ _ 0 0 0 stale _ _ 0 0 0 stale _ _',
        },
      ],
    },
    { condition: 'both probes are absent', series: [] },
  ].flatMap((outage): GrafanaRuleCase[] => [
    {
      rule: 'NixieUnavailable',
      outcome: 'fires',
      behaviour: `fires when ${outage.condition}`,
      series: outage.series,
      evalTime: '16m',
      alerts: [
        {
          labels: { target: 'nixie-availability', ...nixieRepo },
          annotations: {
            summary: 'nixie at http://nixie.example.invalid/health/ready is unready or unreachable',
          },
        },
      ],
    },
    {
      rule: 'NixieDegraded',
      outcome: 'clears',
      behaviour: `stays quiet when ${outage.condition}`,
      series: outage.series,
      evalTime: '16m',
      alerts: [],
    },
  ]),
  {
    rule: 'NixieUnavailable',
    outcome: 'clears',
    behaviour: 'stays quiet while the availability probe passes',
    series: [{ series: 'probe_success{target="nixie-availability"}', values: '1x20' }],
    evalTime: '6m',
    alerts: [],
  },
  {
    rule: 'NixieDegraded',
    outcome: 'fires',
    behaviour: 'fires when the status probe measures a degraded body for 15 minutes',
    series: [
      { series: 'probe_success{target="nixie-availability"}', values: '1x30' },
      { series: 'probe_success{target="nixie-status"}', values: '0x30' },
    ],
    evalTime: '16m',
    alerts: [
      {
        labels: { target: 'nixie-status', ...nixieRepo },
        annotations: {
          summary:
            'nixie at http://nixie.example.invalid/health/ready reports degraded health or the status probe is missing',
        },
      },
    ],
  },
  {
    rule: 'NixieDegraded',
    outcome: 'clears',
    behaviour: 'stays quiet while nixie reports ready',
    series: [
      { series: 'probe_success{target="nixie-availability"}', values: '1x30' },
      { series: 'probe_success{target="nixie-status"}', values: '1x30' },
    ],
    evalTime: '16m',
    alerts: [],
  },
];
