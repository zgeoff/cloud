import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { buildBoxxySpec } from './build-boxxy-spec.ts';

test('it runs the server as one nonroot replica on a read-only root, with every variable from its Secret, a retained 1 GiB volume at /data, a disk-backed /tmp and no seccomp profile, so it can create user namespaces', () => {
  const serviceName = output('boxxy');
  const envSecret = output('boxxy-env-0a1b2c3d');

  const image =
    'ghcr.io/zgeoff/cloud-boxxy:0123456@sha256:4444444444444444444444444444444444444444444444444444444444444444';

  expect(buildBoxxySpec({ image, serviceName, envSecret, pullSecret: 'ghcr-pull' })).toStrictEqual({
    replicas: 1,
    updateStrategy: { type: 'RollingUpdate' },
    podManagementPolicy: 'Parallel',
    serviceName,
    selector: { matchLabels: { app: 'boxxy-server' } },
    template: {
      metadata: { labels: { app: 'boxxy-server' } },
      spec: {
        securityContext: {
          fsGroup: 65_532,
          runAsNonRoot: true,
          seccompProfile: { type: 'Unconfined' },
        },
        hostUsers: false,
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        imagePullSecrets: [{ name: 'ghcr-pull' }],
        terminationGracePeriodSeconds: 60,
        volumes: [{ name: 'tmp', emptyDir: { sizeLimit: '2Gi' } }],
        containers: [
          {
            name: 'boxxy',
            image,
            ports: [{ name: 'rpc', containerPort: 8090 }],
            envFrom: [{ secretRef: { name: envSecret } }],
            env: [
              { name: 'BOXXY_ATC_URL', value: 'https://atc.geoff.cloud' },
              { name: 'BOXXY_ATC_SKILLS_ROOT', value: '/var/lib/boxxy-skills' },
            ],
            readinessProbe: { tcpSocket: { port: 8090 }, periodSeconds: 10, failureThreshold: 3 },
            livenessProbe: { tcpSocket: { port: 8090 }, periodSeconds: 30, failureThreshold: 3 },
            volumeMounts: [
              { name: 'data', mountPath: '/data' },
              { name: 'tmp', mountPath: '/tmp' },
            ],
            securityContext: {
              allowPrivilegeEscalation: false,
              readOnlyRootFilesystem: true,
              capabilities: { drop: ['ALL'] },
              procMount: 'Unmasked',
              runAsUser: 65_532,
              runAsGroup: 65_532,
            },
            resources: {
              requests: { cpu: '100m', memory: '512Mi' },
              limits: { memory: '4Gi' },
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
