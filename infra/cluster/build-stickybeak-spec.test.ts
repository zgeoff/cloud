import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { buildStickybeakSpec } from './build-stickybeak-spec.ts';

test("it runs one hardened server as the image's user, on a retained volume, with its config mounted read-only and no liveness check on /health", () => {
  const serviceName = output('stickybeak');
  const configSecret = output('stickybeak-config-0a1b2c3d');

  const image =
    'ghcr.io/zgeoff/stickybeak:0.1.0@sha256:4444444444444444444444444444444444444444444444444444444444444444';

  expect(buildStickybeakSpec({ image, serviceName, configSecret })).toStrictEqual({
    replicas: 1,
    updateStrategy: { type: 'RollingUpdate' },
    podManagementPolicy: 'Parallel',
    serviceName,
    selector: { matchLabels: { app: 'stickybeak' } },
    template: {
      metadata: { labels: { app: 'stickybeak' } },
      spec: {
        securityContext: {
          fsGroup: 1000,
          runAsNonRoot: true,
          seccompProfile: { type: 'RuntimeDefault' },
        },
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        volumes: [
          { name: 'tmp', emptyDir: {} },
          { name: 'config', secret: { secretName: configSecret, defaultMode: 0o440 } },
        ],
        containers: [
          {
            name: 'stickybeak',
            image,
            args: ['--config', '/etc/stickybeak/stickybeak.yaml'],
            ports: [
              { name: 'api', containerPort: 8417 },
              { name: 'webhook', containerPort: 8418 },
            ],
            startupProbe: {
              httpGet: { path: '/health', port: 8417 },
              periodSeconds: 10,
              timeoutSeconds: 10,
              failureThreshold: 30,
            },
            readinessProbe: {
              httpGet: { path: '/health', port: 8417 },
              periodSeconds: 10,
              timeoutSeconds: 10,
              failureThreshold: 3,
            },
            livenessProbe: { tcpSocket: { port: 8417 }, periodSeconds: 30, failureThreshold: 3 },
            volumeMounts: [
              { name: 'data', mountPath: '/data' },
              { name: 'tmp', mountPath: '/tmp' },
              { name: 'config', mountPath: '/etc/stickybeak', readOnly: true },
            ],
            securityContext: {
              allowPrivilegeEscalation: false,
              readOnlyRootFilesystem: true,
              capabilities: { drop: ['ALL'] },
              runAsUser: 1000,
              runAsGroup: 1000,
            },
            resources: {
              requests: { cpu: '100m', memory: '128Mi' },
              limits: { memory: '1Gi' },
            },
          },
        ],
      },
    },
    volumeClaimTemplates: [
      {
        metadata: { name: 'data' },
        spec: {
          accessModes: ['ReadWriteOnce'],
          storageClassName: 'local-path-retain',
          resources: { requests: { storage: '1Gi' } },
        },
      },
    ],
  });
});
