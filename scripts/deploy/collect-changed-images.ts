import { stackImages } from './constants.ts';
import type { ImageRefs } from './types.ts';

// Collects the names of the images that the run built and the stack does not hold yet.
export function collectChangedImages(built: ImageRefs, applied: ImageRefs): string[] {
  return stackImages.flatMap((image) =>
    built[image.name] === applied[image.name] ? [] : [image.name],
  );
}
