import type { input } from '@pulumi/kubernetes/types';
import type { Output } from '@pulumi/pulumi';
import { pepysWorkloads } from '../shared/pepys-workloads.ts';
import { buildPepysContainerSecurity } from './build-pepys-container-security.ts';
import { buildPepysPodSecurity } from './build-pepys-pod-security.ts';

interface PepysS2SpecInputs {
  readonly image: string;

  // the Secret with s2-lite's Garage key, as AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY
  readonly envSecret: Output<string>;
}

const s2 = pepysWorkloads.s2;

export function buildPepysS2Spec(inputs: PepysS2SpecInputs) {
  return {
    replicas: 1,

    // two s2-lite processes on one bucket path would both write the log
    strategy: { type: 'Recreate' },
    selector: { matchLabels: s2.labels },
    template: {
      metadata: { labels: s2.labels },
      spec: {
        ...buildPepysPodSecurity(),
        volumes: [{ name: 'tmp', emptyDir: {} }],
        containers: [
          {
            name: 's2',
            image: inputs.image,
            args: ['lite', '--bucket', s2.bucket, '--path', s2.path, '--port', String(s2.port)],
            ports: [{ name: 'http', containerPort: s2.port }],
            env: [
              { name: 'AWS_ENDPOINT_URL_S3', value: pepysWorkloads.garage.url },
              { name: 'AWS_REGION', value: 'garage' },

              // warnings and errors only, except s2-lite's own start and stop lines: at info,
              // tower_http logs every request. NO_COLOR keeps ANSI codes out of the log lines.
              { name: 'RUST_LOG', value: 'warn,s2_lite=info' },
              { name: 'NO_COLOR', value: '1' },

              // s2-lite hands SL8_ variables to SlateDB, its storage engine, whose caches alone hold
              // up to 640MiB. With SlateDB's defaults, unflushed writes and compactions add enough
              // to pass the memory limit. SlateDB ignores a misspelt name without a warning.
              { name: 'SL8_L0_SST_SIZE_BYTES', value: String(16 * 1024 * 1024) },
              { name: 'SL8_L0_MAX_SSTS', value: '32' },
              { name: 'SL8_L0_MAX_SSTS_PER_KEY', value: '32' },
              { name: 'SL8_MAX_UNFLUSHED_BYTES', value: String(256 * 1024 * 1024) },
              { name: 'SL8_COMPACTOR_OPTIONS.MAX_CONCURRENT_COMPACTIONS', value: '2' },
              { name: 'SL8_COMPACTOR_OPTIONS.WORKER.MAX_CONCURRENT_COMPACTIONS', value: '2' },
              { name: 'SL8_COMPACTOR_OPTIONS.WORKER.MAX_SUBCOMPACTIONS', value: '1' },
            ],
            envFrom: [{ secretRef: { name: inputs.envSecret } }],
            readinessProbe: {
              tcpSocket: { port: s2.port },
              periodSeconds: 10,
              failureThreshold: 3,
            },
            volumeMounts: [{ name: 'tmp', mountPath: '/tmp' }],
            securityContext: buildPepysContainerSecurity(),

            // Under a local load of 12MiB/s for 5 minutes and a full read back, s2-lite 0.43.2 peaked
            // at 1375MiB with the SL8_ settings above. With the defaults, the kernel OOM-killed it at
            // this limit after 96 seconds.
            resources: { requests: { cpu: '50m', memory: '256Mi' }, limits: { memory: '1536Mi' } },
          },
        ],
      },
    },
  } satisfies input.apps.v1.DeploymentSpec;
}
