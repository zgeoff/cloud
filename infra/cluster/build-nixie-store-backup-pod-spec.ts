import type { input } from '@pulumi/kubernetes/types';
import type { Input } from '@pulumi/pulumi';

interface NixieStoreBackupPodInputs {
  // the text of deploy/nixie/backup/backup.sh
  readonly script: string;

  // the image the server runs, because its nixie command talks to that server
  readonly nixieImage: string;

  // the image with restic
  readonly image: string;
  readonly claim: Input<string>;

  // the Secret with restic's and R2's environment
  readonly envSecret: string;

  // the dockerconfigjson Secret that pulls the private restic image
  readonly pullSecret: string;
}

// The running server writes the copy itself, when the first container asks it to through the socket
// beside the store. So both containers see the volume at the path the server has it at.
export function buildNixieStoreBackupPodSpec(inputs: NixieStoreBackupPodInputs) {
  const securityContext = {
    allowPrivilegeEscalation: false,
    readOnlyRootFilesystem: true,
    capabilities: { drop: ['ALL'] },
  };

  return {
    // a retry is a new pod, so it makes a new copy before it uploads
    restartPolicy: 'Never',

    // nixie's own user, the only one its socket answers
    securityContext: {
      runAsNonRoot: true,
      runAsUser: 10_001,
      runAsGroup: 10_001,
      seccompProfile: { type: 'RuntimeDefault' },
    },
    automountServiceAccountToken: false,
    enableServiceLinks: false,
    imagePullSecrets: [{ name: inputs.pullSecret }],
    initContainers: [
      {
        name: 'copy',
        image: inputs.nixieImage,
        command: ['/bin/sh', '-c', inputs.script, 'backup.sh', 'copy'],

        // Only a running nixie knows the root key. With the files folder set and no key, the command
        // refuses when nixie is stopped, so it never opens the store itself.
        env: [{ name: 'NIXIE_FILES_DIR', value: '/data/files' }],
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
        image: inputs.image,
        command: ['/bin/sh', '-c', inputs.script, 'backup.sh', 'upload'],
        env: [{ name: 'HOME', value: '/tmp' }],
        envFrom: [{ secretRef: { name: inputs.envSecret } }],
        volumeMounts: [
          { name: 'data', mountPath: '/data/outgoing', subPath: 'outgoing' },
          { name: 'tmp', mountPath: '/tmp' },
        ],

        // restic was killed at 512Mi on a store of this size
        resources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '2Gi' } },
        securityContext,
      },
    ],
    volumes: [
      { name: 'data', persistentVolumeClaim: { claimName: inputs.claim } },
      { name: 'tmp', emptyDir: {} },
    ],
  } satisfies input.core.v1.PodSpec;
}
