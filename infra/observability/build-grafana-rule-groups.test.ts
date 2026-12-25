import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { buildGrafanaRuleGroups } from './build-grafana-rule-groups.ts';

test('it puts each folder in one group of 60-second evaluations, with each rule as a Prometheus query, a threshold and every annotation, and $value as query A', () => {
  const clusterUID = output('geoff-cloud-cluster');
  const alertPathUID = output('geoff-cloud-alert-path');

  expect(
    buildGrafanaRuleGroups(
      [
        {
          name: 'DiskFull',
          folder: 'cluster',
          query: 'disk_free_ratio',
          threshold: { op: '<', value: 0.1 },
          for: '5m',
          noData: 'alerting',
          acts: 'agent',
          repo: 'zgeoff/cloud',
          target: 'each disk keeps 10% free',
          summary: 'the disk is {{ $value | humanizePercentage }} free',
          impact: 'Writes fail once it fills.',
          firstStep: 'Find what grew past {{ $values.B.Value }}, with {{ $valueText }} left.',
          dashboard: 'General / Disks / Free',
          logQuery: '{unit="disk.service"}',
          clears: 'The disk has 10% free.',
        },
        {
          name: 'PodRestarts',
          folder: 'cluster',
          query: 'pod_restarts',
          threshold: { op: '>', value: 3 },
          for: '10m',
          noData: 'ok',
          acts: 'agent',
          repo: 'zgeoff/cloud',
          target: 'pods restart under 3 times',
          summary: 'a pod restarted {{ $value }} times',
          impact: 'Its work restarts.',
          firstStep: 'Read the pod logs.',
          dashboard: 'General / Pods / Restarts',
          clears: 'The pod stops restarting.',
          ownerIf: 'The fix needs a paid node.',
          runbook: 'docs/runbooks/pods.md',
        },
        {
          name: 'PathDown',
          folder: 'alert-path',
          query: 'vector(1)',
          threshold: { op: '==', value: 0 },
          for: '5m',
          noData: 'ok',
          target: 'the path answers',
          summary: 'the path is down',
          impact: 'No alert lands.',
          firstStep: 'Read its logs.',
          dashboard: 'General / Path / Up',
          clears: 'The path answers.',
          scrapedAt: '{{ $value }}',
          queryFailure: 'alerting',
        },
      ],
      {
        cluster: clusterUID,
        host: output('geoff-cloud-host'),
        services: output('geoff-cloud-services'),
        security: output('geoff-cloud-security'),
        'alert-path': alertPathUID,
      },
    ),
  ).toStrictEqual([
    {
      folder: 'cluster',
      args: {
        name: 'cluster',
        folderUid: clusterUID,
        intervalSeconds: 60,
        rules: [
          {
            name: 'DiskFull',
            uid: 'DiskFull',
            for: '5m',
            condition: 'B',
            noDataState: 'Alerting',
            execErrState: 'KeepLast',
            labels: { acts: 'agent', repo: 'zgeoff/cloud' },
            annotations: {
              summary: 'the disk is {{ $values.A.Value | humanizePercentage }} free',
              impact: 'Writes fail once it fills.',
              firstStep: 'Find what grew past {{ $values.B.Value }}, with {{ $valueText }} left.',
              target: 'each disk keeps 10% free',
              dashboard: 'General / Disks / Free',
              logQuery: '{unit="disk.service"}',
              clears: 'The disk has 10% free.',
            },
            datas: [
              {
                refId: 'A',
                datasourceUid: 'prometheus',
                relativeTimeRange: { from: 600, to: 0 },
                model: '{"refId":"A","expr":"disk_free_ratio","instant":true,"range":false}',
              },
              {
                refId: 'B',
                datasourceUid: '__expr__',
                relativeTimeRange: { from: 0, to: 0 },
                model:
                  '{"refId":"B","type":"threshold","expression":"A","conditions":[{"evaluator":{"type":"lt","params":[0.1]}}]}',
              },
            ],
          },
          {
            name: 'PodRestarts',
            uid: 'PodRestarts',
            for: '10m',
            condition: 'B',
            noDataState: 'OK',
            execErrState: 'KeepLast',
            labels: { acts: 'agent', repo: 'zgeoff/cloud' },
            annotations: {
              summary: 'a pod restarted {{ $values.A.Value }} times',
              impact: 'Its work restarts.',
              firstStep: 'Read the pod logs.',
              target: 'pods restart under 3 times',
              dashboard: 'General / Pods / Restarts',
              clears: 'The pod stops restarting.',
              ownerIf: 'The fix needs a paid node.',
              runbook: 'docs/runbooks/pods.md',
            },
            datas: [
              {
                refId: 'A',
                datasourceUid: 'prometheus',
                relativeTimeRange: { from: 600, to: 0 },
                model: '{"refId":"A","expr":"pod_restarts","instant":true,"range":false}',
              },
              {
                refId: 'B',
                datasourceUid: '__expr__',
                relativeTimeRange: { from: 0, to: 0 },
                model:
                  '{"refId":"B","type":"threshold","expression":"A","conditions":[{"evaluator":{"type":"gt","params":[3]}}]}',
              },
            ],
          },
        ],
      },
    },
    {
      folder: 'alert-path',
      args: {
        name: 'alert-path',
        folderUid: alertPathUID,
        intervalSeconds: 60,
        rules: [
          {
            name: 'PathDown',
            uid: 'PathDown',
            for: '5m',
            condition: 'B',
            noDataState: 'OK',
            execErrState: 'Alerting',
            labels: {},
            annotations: {
              summary: 'the path is down',
              impact: 'No alert lands.',
              firstStep: 'Read its logs.',
              target: 'the path answers',
              dashboard: 'General / Path / Up',
              clears: 'The path answers.',
              scrapedAt: '{{ $values.A.Value }}',
            },
            datas: [
              {
                refId: 'A',
                datasourceUid: 'prometheus',
                relativeTimeRange: { from: 600, to: 0 },
                model: '{"refId":"A","expr":"vector(1)","instant":true,"range":false}',
              },
              {
                refId: 'B',
                datasourceUid: '__expr__',
                relativeTimeRange: { from: 0, to: 0 },
                model:
                  '{"refId":"B","type":"threshold","expression":"A","conditions":[{"evaluator":{"type":"eq","params":[0]}}]}',
              },
            ],
          },
        ],
      },
    },
  ]);
});
