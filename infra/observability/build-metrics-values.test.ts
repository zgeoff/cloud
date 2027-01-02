import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { output } from '@pulumi/pulumi';
import { buildMetricsValues } from './build-metrics-values.ts';

test("it switches off the chart's alerting rule groups and Alertmanager, drops the kubelet's copy of the control plane's series, picks up every monitor and rule, reads the host's systemd units, and serves Grafana on its node port from a write-ahead logged database with query retries, on a retained volume that one pod at a time holds, with a claim that never takes its volume's name", () => {
  const password = output('grafana-admin-password');

  expect(buildMetricsValues({ password })).toStrictEqual({
    defaultRules: {
      rules: {
        alertmanager: false,
        configReloaders: false,
        etcd: false,
        general: false,
        kubeApiserverSlos: false,
        kubeControllerManager: false,
        kubeProxy: false,
        kubeSchedulerAlerting: false,
        kubeStateMetrics: false,
        kubernetesApps: false,
        kubernetesResources: false,
        kubernetesStorage: false,
        kubernetesSystem: false,
        network: false,
        nodeExporterAlerting: false,
        prometheus: false,
        prometheusOperator: false,
      },
    },
    alertmanager: { enabled: false },
    kubeEtcd: { enabled: false },
    kubeControllerManager: { enabled: false },
    kubeScheduler: { enabled: false },
    kubeProxy: { enabled: false },
    kubelet: {
      serviceMonitor: {
        metricRelabelings: [
          {
            action: 'drop',
            sourceLabels: ['__name__', 'le'],
            regex: String.raw`(csi_operations|storage_operation_duration)_seconds_bucket;(0.25|2.5|15|25|120|600)(\.0)?`,
          },
          {
            action: 'drop',
            sourceLabels: ['__name__'],
            regex: '(apiserver|etcd|workqueue|scheduler|kine)_.+',
          },
        ],
      },
    },
    prometheusOperator: { admissionWebhooks: { enabled: false }, tls: { enabled: false } },
    prometheus: {
      prometheusSpec: {
        additionalScrapeConfigs: [
          {
            job_name: 'home-node-exporter',
            sample_limit: 50_000,
            static_configs: [
              {
                targets: ['100.77.108.100:9100'],
                labels: {
                  job: 'node-exporter',
                  instance: 'geoffcloud-home',
                  host: 'geoffcloud-home',
                },
              },
            ],
          },
        ],
        retention: '30d',
        retentionSize: '8GB',
        resources: { requests: { cpu: '100m', memory: '512Mi' }, limits: { memory: '1Gi' } },
        serviceMonitorSelectorNilUsesHelmValues: false,
        podMonitorSelectorNilUsesHelmValues: false,
        ruleSelectorNilUsesHelmValues: false,
        storageSpec: {
          volumeClaimTemplate: {
            spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '10Gi' } } },
          },
        },
      },
    },
    'prometheus-node-exporter': {
      extraArgs: [
        '--collector.filesystem.mount-points-exclude=^/(dev|proc|sys|run/containerd/.+|var/lib/containers/storage/.+|var/lib/kubelet/.+)($|/)',
        '--collector.filesystem.fs-types-exclude=^(autofs|binfmt_misc|bpf|cgroup2?|configfs|debugfs|devpts|devtmpfs|fusectl|hugetlbfs|iso9660|mqueue|nsfs|overlay|proc|procfs|pstore|rpc_pipefs|securityfs|selinuxfs|squashfs|sysfs|tracefs|erofs)$',
        '--collector.textfile.directory=/host/root/var/lib/node-exporter/textfile',
        '--collector.systemd',
        String.raw`--collector.systemd.unit-include=.+\.service`,
      ],
      env: {
        DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${join('/host/root', 'run/dbus/system_bus_socket')}`,
      },
    },
    grafana: {
      adminPassword: password,
      service: { type: 'NodePort', nodePort: 30_300 },
      resources: { requests: { cpu: '50m', memory: '256Mi' }, limits: { memory: '768Mi' } },
      persistence: {
        enabled: true,
        size: '1Gi',
        storageClassName: 'local-path-retain',
        lookupVolumeName: false,
      },
      deploymentStrategy: { type: 'Recreate' },
      additionalDataSources: [
        { name: 'Loki', type: 'loki', url: 'http://loki.observability.svc:3100', access: 'proxy' },
      ],
      'grafana.ini': {
        server: { root_url: 'http://100.69.47.33:30300/' },
        database: { wal: true, query_retries: 5 },
      },
      sidecar: { datasources: { alertmanager: { enabled: false } } },
      deleteDatasources: [{ name: 'Alertmanager', orgId: 1 }],
    },
  });
});
