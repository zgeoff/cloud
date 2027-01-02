import { join } from 'node:path';
import type { Output } from '@pulumi/pulumi';
import { topology } from '@zgeoff/cloud-topology';
import { grafanaTailnetURL } from './grafana-tailnet-url.ts';
import { lokiURL } from './loki-url.ts';

// the textfile collector reads metrics that host timers write; node-exporter sees the host root
// at /host/root
const nodeExporterArgs = [
  '--collector.filesystem.mount-points-exclude=^/(dev|proc|sys|run/containerd/.+|var/lib/containers/storage/.+|var/lib/kubelet/.+)($|/)',
  '--collector.filesystem.fs-types-exclude=^(autofs|binfmt_misc|bpf|cgroup2?|configfs|debugfs|devpts|devtmpfs|fusectl|hugetlbfs|iso9660|mqueue|nsfs|overlay|proc|procfs|pstore|rpc_pipefs|securityfs|selinuxfs|squashfs|sysfs|tracefs|erofs)$',
  `--collector.textfile.directory=/host/root${topology.nodeExporter.textfileDir}`,

  // each service's state, from systemd over the host's system bus, for the failed-unit alert
  '--collector.systemd',
  String.raw`--collector.systemd.unit-include=.+\.service`,
];

// the host's system bus socket, through the host root mount
const nodeExporterEnv = {
  DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${join('/host/root', 'run/dbus/system_bus_socket')}`,
};

// the chart's rule groups that hold only alerting rules, by their defaultRules.rules key in
// kube-prometheus-stack 91.8.2
const alertingRuleGroups = [
  'alertmanager',
  'configReloaders',
  'etcd',
  'general',
  'kubeApiserverSlos',
  'kubeControllerManager',
  'kubeProxy',
  'kubeSchedulerAlerting',
  'kubeStateMetrics',
  'kubernetesApps',
  'kubernetesResources',
  'kubernetesStorage',
  'kubernetesSystem',
  'network',
  'nodeExporterAlerting',
  'prometheus',
  'prometheusOperator',
];

// Grafana idles near 240Mi, and each query and each plugin backend it installs at start adds
// to that: at a 256Mi limit, Explore got it OOM-killed.
const grafanaResources = { requests: { cpu: '50m', memory: '256Mi' }, limits: { memory: '768Mi' } };

// Prometheus sets GOMEMLIMIT to 0.9 of its limit, and the rest holds the TSDB's mmapped chunks: at
// 512Mi the heap reached 430MB and the kernel reclaimed those pages without pause. The headroom
// covers node-exporter's ZFS series, which grow with each imp's datasets.
const prometheusResources = {
  requests: { cpu: '100m', memory: '512Mi' },
  limits: { memory: '1Gi' },
};

// k3s's kubelet /metrics serves the whole k3s process, so the kubelet job drops the control plane's
// series, which the chart's rules and dashboards read from the apiserver job. The first rule is
// the chart's default, which this list replaces.
const kubeletMetricRelabelings = [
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
];

// Grafana's NodePort comes from topology, as grafanaTailnetURL's does, so root_url names the port
// the Service opens
interface GrafanaInputs {
  readonly password: Output<string>;
}

export function buildMetricsValues(grafana: GrafanaInputs): Record<string, unknown> {
  return {
    // Grafana evaluates every alert rule, so the chart keeps only its recording rules, which its
    // dashboards read, and runs no Alertmanager. Each group switched off here holds alerting rules
    // alone.
    defaultRules: { rules: Object.fromEntries(alertingRuleGroups.map((group) => [group, false])) },
    alertmanager: { enabled: false },

    // k3s runs these inside the k3s binary, whose metrics the apiserver and kubelet jobs scrape
    kubeEtcd: { enabled: false },
    kubeControllerManager: { enabled: false },
    kubeScheduler: { enabled: false },
    kubeProxy: { enabled: false },
    kubelet: { serviceMonitor: { metricRelabelings: kubeletMetricRelabelings } },

    // a Helm hook Job makes the webhook's TLS secret, and Pulumi does not run Helm
    // hooks, so the operator waits on that secret forever. One node, one operator:
    // the webhook only validates rules, so go without it.
    prometheusOperator: { admissionWebhooks: { enabled: false }, tls: { enabled: false } },
    prometheus: {
      prometheusSpec: {
        additionalScrapeConfigs: [
          {
            job_name: 'home-node-exporter',
            sample_limit: 50_000,
            static_configs: [
              {
                targets: [
                  `${topology.tailnet.nodes.geoffcloudHome.address}:${topology.nodeExporter.homePort}`,
                ],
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
        resources: prometheusResources,

        // pick up every ServiceMonitor, PodMonitor and PrometheusRule, not only the chart's own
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

    'prometheus-node-exporter': { extraArgs: nodeExporterArgs, env: nodeExporterEnv },
    grafana: {
      adminPassword: grafana.password,
      service: { type: 'NodePort', nodePort: topology.k3s.grafanaNodePort },
      resources: grafanaResources,

      // Grafana's SQLite database holds its service accounts, which the chart's emptyDir loses
      // with the pod; Recreate keeps two pods off the one database file during a rollout
      persistence: {
        enabled: true,
        size: '1Gi',

        // keeps the volume when the claim is deleted
        storageClassName: 'local-path-retain',

        // Pulumi's Chart runs the chart's lookup against the cluster, so a bound claim would gain
        // its volumeName, and Pulumi replaces a claim on any change to its spec
        lookupVolumeName: false,
      },
      deploymentStrategy: { type: 'Recreate' },
      additionalDataSources: [{ name: 'Loki', type: 'loki', url: lokiURL, access: 'proxy' }],

      // each alert's generatorURL and Grafana's own links open from an imp or the PC by the host's
      // MagicDNS name
      'grafana.ini': {
        server: { root_url: `${grafanaTailnetURL}/` },

        // In SQLite's default journal mode, each write locks readers out for three fsyncs, so on a
        // busy disk API calls and rule evaluations fail with SQLITE_BUSY. The write-ahead log stops
        // that, and the retries save the alert history that two writes at once would lose.
        database: { wal: true, query_retries: 5 },
      },

      // no Alertmanager datasource: Grafana's own alerting needs none; Grafana keeps a datasource
      // it once provisioned, so deleteDatasources removes that copy
      sidecar: { datasources: { alertmanager: { enabled: false } } },
      deleteDatasources: [{ name: 'Alertmanager', orgId: 1 }],
    },
  };
}
