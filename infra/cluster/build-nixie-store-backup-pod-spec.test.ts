import { expect, test } from 'bun:test';
import { buildNixieStoreBackupPodSpec } from './build-nixie-store-backup-pod-spec.ts';

test("it copies with nixie's image at the server's own path, then uploads from only the copy's folder", () => {
  const securityContext = {
    allowPrivilegeEscalation: false,
    readOnlyRootFilesystem: true,
    capabilities: { drop: ['ALL'] },
  };

  expect(
    buildNixieStoreBackupPodSpec({
      script: 'echo hello',
      nixieImage: 'ghcr.io/zgeoff/nixie:1.0.0',
      image: 'ghcr.io/zgeoff/atc-gateway-backup:1.0.0',
      claim: 'nixie-data',
      envSecret: 'nixie-store-backup',
      pullSecret: 'ghcr-pull',
    }),
  ).toStrictEqual({
    restartPolicy: 'Never',
    securityContext: {
      runAsNonRoot: true,
      runAsUser: 10_001,
      runAsGroup: 10_001,
      seccompProfile: { type: 'RuntimeDefault' },
    },
    automountServiceAccountToken: false,
    enableServiceLinks: false,
    imagePullSecrets: [{ name: 'ghcr-pull' }],
    initContainers: [
      {
        name: 'copy',
        image: 'ghcr.io/zgeoff/nixie:1.0.0',
        command: ['/bin/sh', '-c', 'echo hello', 'backup.sh', 'copy'],
        env: [{ name: 'OUTGOING', value: '/data/outgoing' }],
        volumeMounts: [
          { name: 'data', mountPath: '/data' },
          { name: 'tmp', mountPath: '/tmp' },
        ],
        resources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '1Gi' } },
        securityContext,
      },
    ],
    containers: [
      {
        name: 'upload',
        image: 'ghcr.io/zgeoff/atc-gateway-backup:1.0.0',
        command: ['/bin/sh', '-c', 'echo hello', 'backup.sh', 'upload'],
        env: [
          { name: 'OUTGOING', value: '/data/outgoing' },
          { name: 'HOME', value: '/tmp' },
        ],
        envFrom: [{ secretRef: { name: 'nixie-store-backup' } }],
        volumeMounts: [
          { name: 'data', mountPath: '/data/outgoing', subPath: 'outgoing' },
          { name: 'tmp', mountPath: '/tmp' },
        ],
        resources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '2Gi' } },
        securityContext,
      },
    ],
    volumes: [
      { name: 'data', persistentVolumeClaim: { claimName: 'nixie-data' } },
      { name: 'tmp', emptyDir: {} },
    ],
  });
});
