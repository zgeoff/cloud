import type { Output } from '@pulumi/pulumi';

// boxxy and pepys verify the tokens that imps on geoffcloud sign with impd's keys, so with impd off
// the program fails, where deploying them would leave them without those keys
export function requireImpdTrustDocument(
  workload: string,
  document: Output<string> | undefined,
): Output<string> {
  if (document === undefined) {
    throw new Error(
      `stack config "impd" must be true while ${workload} deploys: ${workload} trusts the identity keys that impd serves`,
    );
  }

  return document;
}
