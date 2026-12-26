import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { buildBoxxySpec } from './build-boxxy-spec.ts';

test('it keeps the server paused with a nonroot container on a read-only root, with every secret variable from its Secret and the imp door beside them, a retained 1 GiB volume at /data, a disk-backed /tmp and no seccomp profile, so it can create user namespaces', () => {
  const serviceName = output('boxxy');
  const envSecret = output('boxxy-env-0a1b2c3d');
  const impIssuers = output('[{"issuer":"geoffcloud","keys":[],"retire":[]}]');
  const impCallers = '[{"issuer":"geoffcloud","id":"imp-0001","caller":"lead-agent"}]';

  const image =
    'ghcr.io/zgeoff/cloud-boxxy:0123456@sha256:4444444444444444444444444444444444444444444444444444444444444444';

  expect(
    buildBoxxySpec({
      image,
      serviceName,
      envSecret,
      pullSecret: 'ghcr-pull',
      impIssuers,
      impCallers,
    }),
  ).toStrictEqual({
    replicas: 0,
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
              { name: 'BOXXY_IMP_AUDIENCE', value: 'boxxy.imp.internal' },
              { name: 'BOXXY_IMP_ISSUERS', value: impIssuers },
              { name: 'BOXXY_IMP_CALLERS', value: impCallers },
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

test("it opens the door's container port only when the public door is on", async () => {
  const inputs = {
    image: 'ghcr.io/zgeoff/cloud-boxxy:0123456@sha256:abc',
    serviceName: output('boxxy'),
    envSecret: output('boxxy-env'),
    pullSecret: 'ghcr-pull',
    impIssuers: output('[]'),
    impCallers: '[]',
  };

  const rpc = { name: 'rpc', containerPort: 8090 };
  const open = buildBoxxySpec({ ...inputs, hasPublicDoor: true });
  const closed = buildBoxxySpec({ ...inputs, hasPublicDoor: false });

  expect({
    open: await resolveOutput(
      output(open.template).apply((template) => template.spec?.containers[0]?.ports),
    ),
    closed: await resolveOutput(
      output(closed.template).apply((template) => template.spec?.containers[0]?.ports),
    ),
  }).toStrictEqual({ open: [rpc, { name: 'door', containerPort: 8092 }], closed: [rpc] });
});
