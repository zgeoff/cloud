import type { MirrorRef } from './types.ts';

// the shape of the map atc's findRemoteRef reads: a peeled tag sits under its name and `^{}`
export function toRefMap(refs: readonly MirrorRef[]): Map<string, string> {
  const entries = refs.flatMap((ref) => [
    [ref.name, ref.sha] as const,
    ...(ref.peeled === null ? [] : [[`${ref.name}^{}`, ref.peeled] as const]),
  ]);

  return new Map(entries);
}
