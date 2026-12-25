// glm, each secret that an auth profile of the atc daemon in the host's NixOS config names, and
// stickybeak's; infra/impd/build-impd-token-specs.ts holds the same list for the apply
export const atcCloudGrantable: readonly string[] = [
  'glm',
  'claude-setup-token',
  'github-imp-agents',
  'linear-imp-agents',
  'op-connect',
  'pepys-telemetry',
  'gh-read',
  'gh-build',
  'codex-chatgpt',
  'files-upload',
  'stickybeak',
];
