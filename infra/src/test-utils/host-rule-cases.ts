import { topology } from '@zgeoff/cloud-topology';
import type { GrafanaRuleCase } from './types.ts';

const cloud = { acts: 'agent', repo: 'zgeoff/cloud' };

// The promtool cases of the host rules.
export const hostRuleCases: readonly GrafanaRuleCase[] = [
  {
    rule: 'ImpdLocalHealthDown',
    outcome: 'fires',
    behaviour: 'fires when the loopback check fails for 2 minutes',
    series: [{ series: 'impd_local_health_up', values: '0x10' }],
    evalTime: '5m',
    alerts: [
      {
        labels: cloud,
        annotations: { summary: 'impd fails its loopback health check on geoffcloud-ovh' },
      },
    ],
  },
  {
    rule: 'ImpdLocalHealthDown',
    outcome: 'clears',
    behaviour: 'stays quiet while the loopback check passes',
    series: [{ series: 'impd_local_health_up', values: '1x10' }],
    evalTime: '5m',
    alerts: [],
  },

  {
    rule: 'ImpdLocalHealthStale',
    outcome: 'fires',
    behaviour: 'fires when the loopback check stops writing for over 5 minutes',
    series: [{ series: 'impd_local_health_last_check_timestamp_seconds', values: '60x20' }],
    evalTime: '10m',
    alerts: [
      {
        labels: cloud,
        annotations: { summary: 'the impd loopback check last reported 9m 0s ago' },
      },
    ],
  },
  {
    rule: 'ImpdLocalHealthStale',
    outcome: 'fires',
    behaviour: 'fires when the loopback check has never written its metric',
    series: [{ series: 'impd_local_health_up', values: '1x20' }],
    evalTime: '10m',
    alerts: [
      {
        labels: cloud,
        annotations: { summary: 'the impd loopback check last reported 10m 0s ago' },
      },
    ],
  },
  {
    rule: 'ImpdLocalHealthStale',
    outcome: 'clears',
    behaviour: 'stays quiet while the loopback check writes each minute',
    series: [{ series: 'impd_local_health_last_check_timestamp_seconds', values: '0+60x20' }],
    evalTime: '10m',
    alerts: [],
  },

  {
    rule: 'HostBehindLatestBuild',
    outcome: 'fires',
    behaviour: 'fires when the host has run an older build for over a day',
    series: [{ series: 'host_build_lag_seconds{part="system"}', values: '90000x30' }],
    evalTime: '20m',
    alerts: [
      {
        labels: { part: 'system', ...cloud },
        annotations: {
          summary:
            'geoffcloud-ovh has run an older system than the latest green main build for 1d 1h 0m 0s',
        },
      },
    ],
  },
  {
    rule: 'HostBehindLatestBuild',
    outcome: 'clears',
    behaviour: 'stays quiet within a day of the latest build',
    series: [{ series: 'host_build_lag_seconds{part="system"}', values: '3600x30' }],
    evalTime: '20m',
    alerts: [],
  },

  {
    rule: 'HostBuildLagStale',
    outcome: 'fires',
    behaviour: 'fires when the build lag check stops writing for 3 hours',
    interval: '10m',
    series: [{ series: 'host_build_lag_last_check_timestamp_seconds', values: '0x30' }],
    evalTime: '190m',
    alerts: [
      {
        labels: cloud,
        annotations: { summary: 'the host build lag check last reported 3h 10m 0s ago' },
      },
    ],
  },
  {
    rule: 'HostBuildLagStale',
    outcome: 'clears',
    behaviour: 'stays quiet while the build lag check keeps writing',
    interval: '10m',
    series: [{ series: 'host_build_lag_last_check_timestamp_seconds', values: '0+600x30' }],
    evalTime: '190m',
    alerts: [],
  },

  {
    rule: 'BoxxySkillsStale',
    outcome: 'fires',
    behaviour: 'fires when the skills folders have not updated for an hour',
    series: [{ series: 'boxxy_skills_last_success_timestamp_seconds', values: '0x80' }],
    evalTime: '70m',
    alerts: [
      {
        labels: cloud,
        annotations: { summary: 'the skills folders on geoffcloud-ovh last updated 1h 10m 0s ago' },
      },
    ],
  },
  {
    rule: 'BoxxySkillsStale',
    outcome: 'clears',
    behaviour: 'stays quiet while the skills folders update',
    series: [{ series: 'boxxy_skills_last_success_timestamp_seconds', values: '0+60x80' }],
    evalTime: '70m',
    alerts: [],
  },

  {
    rule: 'ImpHealthUnreachable',
    outcome: 'fires',
    behaviour: 'fires when the tailnet probe of impd fails for 5 minutes',
    series: [{ series: 'probe_success{target="imp-health"}', values: '0x20' }],
    evalTime: '6m',
    alerts: [
      {
        labels: { target: 'imp-health', ...cloud },
        annotations: {
          summary: `https://${topology.imp.apiHost}/health fails from the cluster over the tailnet`,
        },
      },
    ],
  },
  {
    rule: 'ImpHealthUnreachable',
    outcome: 'clears',
    behaviour: 'stays quiet while the tailnet probe of impd passes',
    series: [{ series: 'probe_success{target="imp-health"}', values: '1x20' }],
    evalTime: '6m',
    alerts: [],
  },

  {
    rule: 'NodeMemoryMajorPagesFaults',
    outcome: 'fires',
    behaviour: 'fires on 1000 major page faults a second while memory stalls tasks',
    series: [
      {
        series: 'node_vmstat_pgmajfault{job="node-exporter", instance="geoffcloud"}',
        values: '0+60000x30',
      },
      {
        series:
          'node_pressure_memory_waiting_seconds_total{job="node-exporter", instance="geoffcloud"}',
        values: '0+12x30',
      },
    ],
    evalTime: '15m',
    alerts: [
      {
        labels: { job: 'node-exporter', instance: 'geoffcloud', acts: 'none' },
        annotations: {
          summary:
            'geoffcloud-ovh takes 1k major page faults a second while memory or IO stalls its tasks',
        },
      },
    ],
  },
  {
    rule: 'NodeMemoryMajorPagesFaults',
    outcome: 'fires',
    behaviour: 'fires on 1000 major page faults a second while IO stalls tasks and memory does not',
    series: [
      {
        series: 'node_vmstat_pgmajfault{job="node-exporter", instance="geoffcloud"}',
        values: '0+60000x30',
      },
      {
        series:
          'node_pressure_memory_waiting_seconds_total{job="node-exporter", instance="geoffcloud"}',
        values: '0x30',
      },
      {
        series:
          'node_pressure_io_stalled_seconds_total{job="node-exporter", instance="geoffcloud"}',
        values: '0+12x30',
      },
    ],
    evalTime: '15m',
    alerts: [
      {
        labels: { job: 'node-exporter', instance: 'geoffcloud', acts: 'none' },
        annotations: {
          summary:
            'geoffcloud-ovh takes 1k major page faults a second while memory or IO stalls its tasks',
        },
      },
    ],
  },
  {
    rule: 'NodeMemoryMajorPagesFaults',
    outcome: 'clears',
    behaviour: 'stays quiet on major page faults with no memory or IO stall',
    series: [
      {
        series: 'node_vmstat_pgmajfault{job="node-exporter", instance="geoffcloud"}',
        values: '0+60000x30',
      },
      {
        series:
          'node_pressure_memory_waiting_seconds_total{job="node-exporter", instance="geoffcloud"}',
        values: '0x30',
      },
    ],
    evalTime: '15m',
    alerts: [],
  },

  {
    rule: 'NodeClockNotSynchronising',
    outcome: 'fires',
    behaviour: 'fires when the clock stays unsynchronised with a large error',
    series: [
      {
        series: 'node_timex_sync_status{job="node-exporter", instance="geoffcloud"}',
        values: '0x30',
      },
      {
        series: 'node_timex_maxerror_seconds{job="node-exporter", instance="geoffcloud"}',
        values: '16x30',
      },
    ],
    evalTime: '20m',
    alerts: [
      {
        labels: { job: 'node-exporter', instance: 'geoffcloud', ...cloud },
        annotations: { summary: "geoffcloud-ovh's clock has not synchronised for 5 minutes" },
      },
    ],
  },
  {
    rule: 'NodeClockNotSynchronising',
    outcome: 'clears',
    behaviour: 'stays quiet while the clock synchronises',
    series: [
      {
        series: 'node_timex_sync_status{job="node-exporter", instance="geoffcloud"}',
        values: '1x30',
      },
      {
        series: 'node_timex_maxerror_seconds{job="node-exporter", instance="geoffcloud"}',
        values: '16x30',
      },
    ],
    evalTime: '20m',
    alerts: [],
  },
];
