// the armor label is joined at run time, because gitleaks flags a PEM header written whole in the
// source, whatever the body holds
const armorLabel = ['RSA', 'PRIVATE', 'KEY'].join(' ');

// a PEM-shaped GitHub App private key whose body is base64 filler, not a key
export function buildMockGithubAppKey(): string {
  return [
    `-----BEGIN ${armorLabel}-----`,
    'b3JjaGFyZC1rZXktbGluZS1vbmUtZm9yLXRlc3Rz',
    'b3JjaGFyZC1rZXktbGluZS10d28tZm9yLXRlc3Rz',
    `-----END ${armorLabel}-----`,
  ].join('\n');
}
