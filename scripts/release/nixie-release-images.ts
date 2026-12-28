import { z } from 'zod';

export const nixieReleaseImages = z.strictObject({
  nixie: image('nixie'),
  backup: image('nixie-backup'),
  code: image('nixie-code'),
  computer: image('nixie-computer'),
  draw: image('nixie-render'),
});

function image(repository: string) {
  return z
    .string()
    .startsWith(`ghcr.io/zgeoff/${repository}:`)
    .regex(/^[^:]+:[^:@]+@sha256:[a-f0-9]{64}$/u);
}
