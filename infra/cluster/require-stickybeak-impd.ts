import type { Output, Resource } from '@pulumi/pulumi';

export interface StickybeakImpd {
  readonly image: Resource;
  readonly token: Output<string>;
}

// each preview boots from the image that impd imports, so with impd off the program fails, where
// deploying stickybeak would leave every preview without a machine
export function requireStickybeakImpd(impd: StickybeakImpd | undefined) {
  if (impd === undefined) {
    throw new Error(
      'stack config "impd" must be true while stickybeak deploys: impd imports the image its previews boot from',
    );
  }

  return impd;
}
