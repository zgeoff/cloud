import { secret } from '@pulumi/pulumi';
import type { NixieInputs } from '../../inputs/index.ts';

export const importedClaimUID = '00000000-0000-4000-8000-000000000001';

export function buildMockNixieInputs(): NixieInputs {
  return {
    importedClaimUID,
    config: {
      phase: 'v2',
      hostname: 'chat.example.test',
      ownerZone: 'Australia/Sydney',
      image: `ghcr.io/zgeoff/nixie:0.1.0@sha256:${'1'.repeat(64)}`,
      codeImage: `ghcr.io/zgeoff/nixie-code:0.1.0@sha256:${'3'.repeat(64)}`,
      computerImage: `ghcr.io/zgeoff/nixie-computer:0.1.0@sha256:${'3'.repeat(64)}`,
      drawImage: `ghcr.io/zgeoff/nixie-render:0.1.0@sha256:${'3'.repeat(64)}`,
      modelGuestImage: `oven/bun:1.5.0-slim@sha256:${'4'.repeat(64)}`,
    },
    secrets: {
      rootKey: secret(Buffer.alloc(32).toString('base64')),
      ownerName: secret('Fixture'),
      capsolverKey: secret('fake-solver'),
      impdToken: secret('fake-token'),
      dnsToken: secret('fake-dns'),
    },
    backup: {
      image: `ghcr.io/zgeoff/nixie-backup:0.1.0@sha256:${'2'.repeat(64)}`,
      pullCredential: { username: 'fixture', token: secret('fake-pull') },
      secrets: {
        dataRepository: secret('storage/nixie-v2'),
        keyRepository: secret('storage/nixie-v2-keys'),
        dataPassword: secret('data'),
        keyPassword: secret('keys'),
        accessKeyID: secret('id'),
        secretAccessKey: secret('access'),
      },
    },
    storeBackup: {
      image: `ghcr.io/zgeoff/atc-gateway-backup:0.1.0-r1@sha256:${'5'.repeat(64)}`,
      secrets: {
        repository: secret('storage/nixie-store'),
        password: secret('data'),
        accessKeyID: secret('id'),
        secretAccessKey: secret('access'),
      },
    },
  };
}
