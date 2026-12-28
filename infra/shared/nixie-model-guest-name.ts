// The image Job checks this pre-staged name against the digest of the Bun image.
export function nixieModelGuestName(ref: string): string {
  const [, digest] = ref.split('@sha256:');

  if (digest === undefined || !/^[a-f0-9]{64}$/u.test(digest)) {
    throw new Error('nixie.modelGuestImage needs a sha256 digest');
  }

  return `nixie-model-guest-${digest.slice(0, 12)}`;
}
