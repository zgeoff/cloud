import { stackImages } from './constants.ts';
import type { ImageRefs } from './types.ts';

// Reads each stack image's reference from the environment variable that names it. An image that is
// missing, or is not its repository's tag with a digest, fails the whole read, so a deploy never
// falls back to a pin that the checked-in stack config holds.
export function parseImageRefs(
  env: Readonly<Record<string, string | undefined>>,
): ImageRefs | Error {
  const problems: string[] = [];
  const refs: Record<string, string> = {};

  for (const image of stackImages) {
    const value = env[image.env] ?? '';
    const repository = image.repository.replaceAll('.', String.raw`\.`);

    const pattern = new RegExp(`^${repository}:[\\w.-]+@sha256:[0-9a-f]{64}$`, 'u');

    if (value === '') {
      problems.push(`${image.env} is empty: no image of ${image.name} reached the deploy`);
    } else if (pattern.test(value)) {
      refs[image.name] = value;
    } else {
      problems.push(`${image.env} is not ${image.repository}:<tag>@sha256:<digest>: ${value}`);
    }
  }

  return problems.length > 0 ? new Error(problems.join('\n')) : refs;
}
