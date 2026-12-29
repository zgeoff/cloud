import type { input } from '@pulumi/kubernetes/types';
import type { Output } from '@pulumi/pulumi';
import { topology } from '@zgeoff/cloud-topology';
import { boxxyNames } from '../shared/boxxy-names.ts';
import { podLabels } from '../shared/pod-labels.ts';

export const boxxyLabels = podLabels.boxxyServer;

// the image's nonroot user, which owns the volume through fsGroup
const nonrootID = 65_532;

export interface BoxxySpecInputs {
  // the boxxy image, by tag and digest
  readonly image: string;
  readonly serviceName: Output<string>;

  // the Secret that holds every variable the server install reads, by its own name
  readonly envSecret: Output<string>;
  readonly pullSecret: string;

  // stack config "boxxy.publicDoor" is set, so the container serves the door
  readonly hasPublicDoor?: boolean;

  // hq's imp door: a JSON list of the impd trust documents it pins, and a JSON list of the imps it
  // names, each as { issuer, id, caller }
  readonly impIssuers: Output<string>;
  readonly impCallers: string;
}

export function buildBoxxySpec(inputs: BoxxySpecInputs): input.apps.v1.StatefulSetSpec {
  return {
    // SQLite takes one writer
    replicas: 1,

    // a StatefulSet's rolling update stops boxxy-0 before it starts the new one, so two pods never
    // hold the store at once; Parallel lets an apply replace an unready boxxy-0
    updateStrategy: { type: 'RollingUpdate' },
    podManagementPolicy: 'Parallel',
    serviceName: inputs.serviceName,
    selector: { matchLabels: boxxyLabels },
    template: {
      metadata: { labels: boxxyLabels },
      spec: {
        securityContext: {
          fsGroup: nonrootID,
          runAsNonRoot: true,

          // bubblewrap and unshare create user namespaces, which the runtime's default profile
          // refuses to a process without CAP_SYS_ADMIN
          seccompProfile: { type: 'Unconfined' },
        },

        // the pod runs in its own user namespace, so the container's /proc can go unmasked and
        // bwrap can mount a fresh /proc for each evaluator
        hostUsers: false,
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        imagePullSecrets: [{ name: inputs.pullSecret }],

        // a stop waits for the claims in flight, and each agent query and command ends with the pod
        terminationGracePeriodSeconds: 60,
        volumes: [
          // Claude Code, git and noslop write temp files here, and the root is read-only
          { name: 'tmp', emptyDir: { sizeLimit: '2Gi' } },
        ],
        containers: [buildBoxxyContainer(inputs)],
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

// the gateway's public address, which nixie reaches too
const boxxyATCURL = 'https://atc.geoff.cloud';

export const boxxyPort = topology.boxxy.serverPort;

// the public door's port, which only the shared tunnel's connector reaches
export const boxxyDoorPort = topology.boxxy.doorPort;

function buildBoxxyContainer(inputs: BoxxySpecInputs): input.core.v1.Container {
  return {
    name: boxxyNames.container,
    image: inputs.image,
    ports: [
      { name: 'rpc', containerPort: boxxyPort },
      ...(inputs.hasPublicDoor === true ? [{ name: 'door', containerPort: boxxyDoorPort }] : []),
    ],
    envFrom: [{ secretRef: { name: inputs.envSecret } }],

    // not secret: the gateway's address, the folder on the atc daemon's host that holds the skills
    // source at each commit, and the imp door's configuration. The door's audience is the host
    // name impd's boxxy-imp-door secret binds, never the relay's address.
    env: [
      { name: 'BOXXY_ATC_URL', value: boxxyATCURL },
      { name: 'BOXXY_ATC_SKILLS_ROOT', value: topology.boxxy.skillsRoot },
      { name: 'BOXXY_IMP_AUDIENCE', value: topology.boxxy.brokerHost },
      { name: 'BOXXY_IMP_ISSUERS', value: inputs.impIssuers },
      { name: 'BOXXY_IMP_CALLERS', value: inputs.impCallers },
    ],

    // the server answers only under /rpc, so the probes check that it listens
    readinessProbe: { tcpSocket: { port: boxxyPort }, periodSeconds: 10, failureThreshold: 3 },
    livenessProbe: { tcpSocket: { port: boxxyPort }, periodSeconds: 30, failureThreshold: 3 },
    volumeMounts: [
      { name: 'data', mountPath: '/data' },
      { name: 'tmp', mountPath: '/tmp' },
    ],
    securityContext: {
      allowPrivilegeEscalation: false,
      readOnlyRootFilesystem: true,
      capabilities: { drop: ['ALL'] },

      // a masked /proc stops bwrap mounting a fresh one, which Bun needs to start
      procMount: 'Unmasked',
      runAsUser: nonrootID,
      runAsGroup: nonrootID,
    },

    // the server, up to seven Claude Code sessions as hq's limit allows, and noslop's reviews; an
    // estimate with no measured figure yet: read the peak of a week of
    // container_memory_working_set_bytes and tighten it
    resources: {
      requests: { cpu: '100m', memory: '512Mi' },
      limits: { memory: '4Gi' },
    },
  };
}
