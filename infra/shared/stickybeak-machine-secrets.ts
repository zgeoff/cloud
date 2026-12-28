// The secrets that a repo's entry can name, by the name stickybeak's config gives each, with the impd
// secret behind it. impd adds each one to its preview's requests, so the preview never holds it.
export const stickybeakMachineSecrets = {
  'nixie-model': { impzSecret: 'nixie-preview-model' },
} as const;
