import type { input } from '@pulumi/kubernetes/types';
import type { Output } from '@pulumi/pulumi';
import { podLabels } from '../shared/pod-labels.ts';
import { stickybeakNames } from '../shared/stickybeak-names.ts';
import { stickybeakConfigFolder, stickybeakFiles } from './build-stickybeak-config.ts';

export const stickybeakLabels = podLabels.stickybeak;

// the image's bun user, which owns the volume and reads the config through fsGroup
const bunID = 1000;

export interface StickybeakSpecInputs {
  // the stickybeak image, by tag and digest
  readonly image: string;
  readonly serviceName: Output<string>;

  // the Secret that holds the config and each file it names, by its own name
  readonly configSecret: Output<string>;
}

export function buildStickybeakSpec(inputs: StickybeakSpecInputs): input.apps.v1.StatefulSetSpec {
  return {
    // the server holds its database alone, and refuses to start beside another copy
    replicas: 1,

    // a StatefulSet's rolling update stops stickybeak-0 before it starts the new one, so two pods
    // never hold the database at once; Parallel lets an apply replace an unready stickybeak-0
    updateStrategy: { type: 'RollingUpdate' },
    podManagementPolicy: 'Parallel',
    serviceName: inputs.serviceName,
    selector: { matchLabels: stickybeakLabels },
    template: {
      metadata: { labels: stickybeakLabels },
      spec: {
        securityContext: {
          fsGroup: bunID,
          runAsNonRoot: true,
          seccompProfile: { type: 'RuntimeDefault' },
        },
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        volumes: [
          { name: 'tmp', emptyDir: {} },

          // the owner and group may read each file, and nobody may write one
          { name: 'config', secret: { secretName: inputs.configSecret, defaultMode: 0o440 } },
        ],
        containers: [buildStickybeakContainer(inputs)],
      },
    },
    volumeClaimTemplates: [
      {
        metadata: { name: 'data' },
        spec: {
          accessModes: ['ReadWriteOnce'],

          // keeps the volume when the claim is deleted
          storageClassName: 'local-path-retain',
          resources: { requests: { storage: '1Gi' } },
        },
      },
    ],
  };
}

const portCheck = { tcpSocket: { port: stickybeakNames.apiPort } };

function buildStickybeakContainer(inputs: StickybeakSpecInputs): input.core.v1.Container {
  return {
    name: 'stickybeak',
    image: inputs.image,
    args: ['--config', `${stickybeakConfigFolder}/${stickybeakFiles.config}`],
    ports: [
      { name: 'api', containerPort: stickybeakNames.apiPort },
      { name: 'webhook', containerPort: stickybeakNames.webhookPort },
    ],

    // /health lists the machines through impd, so it proves impd's name, certificate and token once,
    // before the pod gets any traffic. An answer can take seconds.
    startupProbe: {
      httpGet: { path: '/health', port: stickybeakNames.apiPort },
      periodSeconds: 10,
      timeoutSeconds: 10,
      failureThreshold: 30,
    },

    // the later checks leave /health out: a slow impd would take the only pod off its Services, and
    // GitHub's deliveries with it, or restart it
    readinessProbe: { ...portCheck, periodSeconds: 10, failureThreshold: 3 },
    livenessProbe: { ...portCheck, periodSeconds: 30, failureThreshold: 3 },
    volumeMounts: [
      { name: 'data', mountPath: '/data' },
      { name: 'tmp', mountPath: '/tmp' },
      { name: 'config', mountPath: stickybeakConfigFolder, readOnly: true },
    ],
    securityContext: {
      allowPrivilegeEscalation: false,
      readOnlyRootFilesystem: true,
      capabilities: { drop: ['ALL'] },
      runAsUser: bunID,
      runAsGroup: bunID,
    },

    // an estimate with no measured figure yet: read the peak of a week of
    // container_memory_working_set_bytes and tighten it
    resources: {
      requests: { cpu: '100m', memory: '128Mi' },
      limits: { memory: '1Gi' },
    },
  };
}
