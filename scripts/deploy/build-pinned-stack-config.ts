import { stackImages } from './constants.ts';
import { findImageLine } from './find-image-line.ts';
import type { ImageRefs } from './types.ts';

// Returns the stack config's text with each stack image's `image:` value replaced by the reference
// in refs, and every other line as it was. A config that lacks an image's `image:` line fails, so a
// renamed key cannot leave a pin unchanged.
export function buildPinnedStackConfig(text: string, refs: ImageRefs): string | Error {
  const lines = text.split('\n');

  for (const image of stackImages) {
    const target = findImageLine(lines, image.stackKey);
    const ref = refs[image.name];

    if (target === undefined || ref === undefined) {
      return new Error(
        `no image: line of ${image.name} under ${image.stackKey}, or no reference for it`,
      );
    }

    lines[target] = `    image: ${ref}`;
  }

  return lines.join('\n');
}
