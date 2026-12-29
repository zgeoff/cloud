import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { buildPepysGarageSpec } from './build-pepys-garage-spec.ts';

test('it runs one single-node Garage as nonroot that creates the facts bucket, with its secrets from the Secret and two retained volumes', () => {
  const configMap = output('pepys-garage-config-0a1b2c3d');
  const envSecret = output('pepys-garage-0a1b2c3d');
  const serviceName = output('pepys-garage');

  const image =
    'dxflrs/garage:v2.5.0@sha256:5555555555555555555555555555555555555555555555555555555555555555';

  const spec = buildPepysGarageSpec({ image, serviceName, configMap, envSecret });

  expect(spec).toStrictEqual({
    replicas: 1,
    updateStrategy: { type: 'RollingUpdate' },
    podManagementPolicy: 'Parallel',
    serviceName,
    selector: { matchLabels: { app: 'pepys-garage' } },
    template: {
      metadata: {
        labels: { app: 'pepys-garage' },
        annotations: { 'kubernetes.io/ingress-bandwidth': '200M' },
      },
      spec: {
        securityContext: {
          fsGroup: 65_532,
          runAsNonRoot: true,
          runAsUser: 65_532,
          runAsGroup: 65_532,
          seccompProfile: { type: 'RuntimeDefault' },
        },
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        volumes: [
          { name: 'config', configMap: { name: configMap } },
          { name: 'tmp', emptyDir: {} },
        ],
        containers: [
          {
            name: 'garage',
            image,
            command: ['/garage', 'server', '--single-node', '--default-bucket'],
            ports: [{ name: 's3', containerPort: 3900 }],
            env: [
              { name: 'GARAGE_CONFIG_FILE', value: '/etc/garage/garage.toml' },
              { name: 'GARAGE_DEFAULT_BUCKET', value: 'facts' },
              { name: 'RUST_LOG', value: 'warn,garage::server=info' },
              { name: 'NO_COLOR', value: '1' },
            ],
            envFrom: [{ secretRef: { name: envSecret } }],
            readinessProbe: { tcpSocket: { port: 3900 }, periodSeconds: 10, failureThreshold: 3 },
            volumeMounts: [
              { name: 'config', mountPath: '/etc/garage', readOnly: true },
              { name: 'meta', mountPath: '/var/lib/garage/meta' },
              { name: 'data', mountPath: '/var/lib/garage/data' },
              { name: 'tmp', mountPath: '/tmp' },
            ],
            securityContext: {
              allowPrivilegeEscalation: false,
              readOnlyRootFilesystem: true,
              capabilities: { drop: ['ALL'] },
            },
            resources: { requests: { cpu: '50m', memory: '256Mi' }, limits: { memory: '512Mi' } },
          },
        ],
      },
    },
    volumeClaimTemplates: [
      {
        metadata: { name: 'meta' },
        spec: {
          accessModes: ['ReadWriteOnce'],
          storageClassName: 'local-path-retain',
          resources: { requests: { storage: '1Gi' } },
        },
      },
      {
        metadata: { name: 'data' },
        spec: {
          accessModes: ['ReadWriteOnce'],
          storageClassName: 'local-path-retain',
          resources: { requests: { storage: '20Gi' } },
        },
      },
    ],
  });
});
