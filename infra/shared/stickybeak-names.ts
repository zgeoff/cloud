import { topology } from '@zgeoff/cloud-topology';

// stickybeak's namespace, workload, Services and ports, which the cluster declares and the tunnel's
// webhook route names
export const stickybeakNames = {
  namespace: 'stickybeak',
  statefulSet: 'stickybeak',

  // the API, the preview links and /health, on the pinned ClusterIP that the host's relay dials
  service: 'stickybeak',
  apiPort: topology.stickybeak.apiPort,

  // GitHub's deliveries, on a listener apart from the API
  webhookService: 'stickybeak-webhook',
  webhookPort: 8418,

  // the image in impd that each preview's machine boots from
  machineImage: 'stickybeak-machine',
  project: 'previews',

  // Pulumi retains the old token. Give it a new name whenever you change its grants.
  token: 'stickybeak-previews',
} as const;
