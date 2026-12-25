import type { Resource } from '@pulumi/pulumi';

// each preview boots from the image that impd imports, so with impd off the program fails, where
// deploying stickybeak would leave every preview without a machine
export function requireStickybeakMachineImage(image: Resource | undefined): Resource {
  if (image === undefined) {
    throw new Error(
      'stack config "impd" must be true while stickybeak deploys: impd imports the image its previews boot from',
    );
  }

  return image;
}
