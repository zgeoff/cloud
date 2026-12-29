import type { input } from '@pulumi/kubernetes/types';
import type { Output } from '@pulumi/pulumi';
import { pepysWorkloads } from '../shared/pepys-workloads.ts';
import { buildPepysContainerSecurity } from './build-pepys-container-security.ts';
import { buildPepysPodSecurity } from './build-pepys-pod-security.ts';

interface PepysGarageSpecInputs {
  readonly image: string;
  readonly serviceName: Output<string>;

  // the ConfigMap that holds deploy/pepys/garage.toml
  readonly configMap: Output<string>;

  // the Secret with GARAGE_RPC_SECRET, GARAGE_ADMIN_TOKEN, and s2-lite's key as
  // GARAGE_DEFAULT_ACCESS_KEY and GARAGE_DEFAULT_SECRET_KEY
  readonly envSecret: Output<string>;
}

const garage = pepysWorkloads.garage;

export function buildPepysGarageSpec(inputs: PepysGarageSpecInputs) {
  return {
    // one node: the cluster has one, and the config sets replication_factor = 1
    replicas: 1,
    updateStrategy: { type: 'RollingUpdate' },
    podManagementPolicy: 'Parallel',
    serviceName: inputs.serviceName,
    selector: { matchLabels: garage.labels },
    template: {
      metadata: {
        labels: garage.labels,

        // During compaction S2 can send Garage 120 MB/s. After the initial burst,
        // k3s limits all incoming traffic to Garage to 25 MB/s.
        annotations: { 'kubernetes.io/ingress-bandwidth': '200M' },
      },
      spec: {
        ...buildPepysPodSecurity(),
        volumes: [
          { name: 'config', configMap: { name: inputs.configMap } },
          { name: 'tmp', emptyDir: {} },
        ],
        containers: [
          {
            name: 'garage',
            image: inputs.image,

            // --single-node assigns the layout at the first start, and --default-bucket creates
            // the log's bucket with s2-lite's key on it, so s2-lite starts with no setup command
            command: ['/garage', 'server', '--single-node', '--default-bucket'],
            ports: [{ name: 's3', containerPort: garage.s3Port }],
            env: [
              { name: 'GARAGE_CONFIG_FILE', value: '/etc/garage/garage.toml' },
              { name: 'GARAGE_DEFAULT_BUCKET', value: pepysWorkloads.s2.bucket },

              // warnings and errors only, except the start and stop lines of garage::server: at
              // info, Garage logs every request and each block it resyncs. NO_COLOR keeps ANSI
              // codes out of the log lines.
              { name: 'RUST_LOG', value: 'warn,garage::server=info' },
              { name: 'NO_COLOR', value: '1' },
            ],
            envFrom: [{ secretRef: { name: inputs.envSecret } }],
            readinessProbe: {
              tcpSocket: { port: garage.s3Port },
              periodSeconds: 10,
              failureThreshold: 3,
            },
            volumeMounts: [
              { name: 'config', mountPath: '/etc/garage', readOnly: true },
              { name: 'meta', mountPath: '/var/lib/garage/meta' },
              { name: 'data', mountPath: '/var/lib/garage/data' },
              { name: 'tmp', mountPath: '/tmp' },
            ],
            securityContext: buildPepysContainerSecurity(),
            resources: { requests: { cpu: '50m', memory: '256Mi' }, limits: { memory: '512Mi' } },
          },
        ],
      },
    },
    volumeClaimTemplates: [buildRetainedClaim('meta', '1Gi'), buildRetainedClaim('data', '20Gi')],
  } satisfies input.apps.v1.StatefulSetSpec;
}

function buildRetainedClaim(name: string, storage: string): input.core.v1.PersistentVolumeClaim {
  return {
    metadata: { name },
    spec: {
      accessModes: ['ReadWriteOnce'],

      // keeps the volume when the claim is deleted
      storageClassName: 'local-path-retain',
      resources: { requests: { storage } },
    },
  };
}
