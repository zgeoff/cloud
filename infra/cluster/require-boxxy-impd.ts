import type { Output } from '@pulumi/pulumi';

export interface BoxxyImpd {
  readonly token: Output<string>;
}

// the server runs a review's imp with a token that impd makes, so with impd off the program fails,
// where deploying boxxy would leave its server unable to start
export function requireBoxxyImpd(impd: BoxxyImpd | undefined) {
  if (impd === undefined) {
    throw new Error(
      'stack config "impd" must be true while boxxy deploys: impd makes the token that boxxy runs its review imps with',
    );
  }

  return impd;
}
