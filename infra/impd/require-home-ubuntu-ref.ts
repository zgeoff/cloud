// The imported tag is mutable. A silent re-pull can change its bytes without changing its name.
export function requireHomeUbuntuRef(digest: string): string {
  if (digest !== 'sha256:2cdbdced2e493da98397988c0b9d4da21e8d4e4294a9bda51ee17d2df95e246a') {
    throw new Error('Review the ubuntu digest on geoffcloud-home before applying');
  }

  return 'mirror.gcr.io/library/ubuntu:24.04';
}
