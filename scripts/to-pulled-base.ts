import { findDockerfileBase } from './find-dockerfile-base.ts';

export type PulledBase = { readonly image: string } | { readonly refusal: string };

// The base that scripts/pull-image.sh pulls before a build of the Dockerfile at the path. The
// script pulls the daemon's own platform, so a base with --platform is refused: its build would
// still pull the other platform once.
export function toPulledBase(path: string, dockerfile: string): PulledBase {
  const base = findDockerfileBase(dockerfile);

  if (base === null) {
    return { refusal: `${path} names no base image in a FROM line` };
  }

  if (base.platform !== null) {
    return {
      refusal: `${path} builds on its base for --platform=${base.platform}, which pull-image.sh does not pull; drop the flag to build on the daemon's own platform`,
    };
  }

  return { image: base.image };
}
