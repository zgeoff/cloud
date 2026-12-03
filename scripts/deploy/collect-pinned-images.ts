import { stackImages } from './constants.ts';
import { findImageLine } from './find-image-line.ts';
import type { ImageRefs } from './types.ts';

// Collects the reference that the stack config pins for each stack image.
export function collectPinnedImages(text: string): ImageRefs | Error {
  const lines = text.split('\n');
  const refs: Record<string, string> = {};

  for (const image of stackImages) {
    const target = findImageLine(lines, image.stackKey);
    const line = target === undefined ? undefined : lines[target];

    if (line === undefined) {
      return new Error(`no image: line of ${image.name} under ${image.stackKey}`);
    }

    refs[image.name] = line.slice('    image: '.length).trim();
  }

  return refs;
}
