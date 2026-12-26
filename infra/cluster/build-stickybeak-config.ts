import { topology } from '@zgeoff/cloud-topology';
import type { StickybeakRepo } from '../inputs/index.ts';
import { stickybeakMachineSecrets } from '../shared/stickybeak-machine-secrets.ts';
import { stickybeakNames } from '../shared/stickybeak-names.ts';

// the pod's paths: the folder the config's Secret mounts at, and the files in it, by the Secret's keys
export const stickybeakConfigFolder = '/etc/stickybeak';

export const stickybeakFiles = {
  config: 'stickybeak.yaml',
  appKey: 'github-app-key.pem',
  webhookSecret: 'webhook-secret',
  impdToken: 'impz-token',
} as const;

export interface StickybeakServerConfigInputs {
  readonly hostname: string;
  readonly repos: readonly StickybeakRepo[];
  readonly appClientID: string;

  // the SHA-256 of each API token, as hex
  readonly ownerTokenHash: string;
  readonly agentsTokenHash: string;
}

// The server's config file, as JSON, which is YAML too. The server refuses a key it doesn't know,
// so each name here is one that the pinned release reads.
export function buildStickybeakConfig(inputs: StickybeakServerConfigInputs): string {
  const config = {
    apiListen: `0.0.0.0:${stickybeakNames.apiPort}`,
    publicURL: `https://${inputs.hostname}`,
    databasePath: '/data/stickybeak.db',
    tokens: [
      { name: 'owner', sha256: inputs.ownerTokenHash },
      { name: 'agents', sha256: inputs.agentsTokenHash },
    ],
    repos: inputs.repos.map((repo) => ({ name: repo.name, secrets: repo.secrets })),
    expiry: { default: '24h', cap: '7d' },
    idleAfter: '10m',
    github: {
      appClientID: inputs.appClientID,
      appKeyFile: `${stickybeakConfigFolder}/${stickybeakFiles.appKey}`,
      webhook: {
        listen: `0.0.0.0:${stickybeakNames.webhookPort}`,
        secretFile: `${stickybeakConfigFolder}/${stickybeakFiles.webhookSecret}`,
      },
    },
    machines: {
      kind: 'impz',

      // impd's certificate is a public one, so the pod needs no CA file
      url: `https://${topology.imp.apiHost}`,
      tokenFile: `${stickybeakConfigFolder}/${stickybeakFiles.impdToken}`,
      project: stickybeakNames.project,
      image: stickybeakNames.machineImage,
      memoryMiB: 1024,
      maxMemoryMiB: 2048,
      secrets: stickybeakMachineSecrets,
    },
  };

  return `${JSON.stringify(config, null, 2)}\n`;
}
