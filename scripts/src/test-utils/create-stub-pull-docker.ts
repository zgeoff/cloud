import type { StubBin } from '@zgeoff/testing/bin';
import { createStubBin } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

export interface StubPullDockerOptions {
  // how many pulls of each image fail before one succeeds; an image it leaves out pulls at once
  readonly failedPulls?: Readonly<Record<string, number>>;
}

// A docker that holds no image, so scripts/pull-image.sh pulls each one, and that answers a build
// with an image ID and a tag, save or rmi with nothing. Its messages are docker 29.8.2's, checked
// 2026-12-27: an inspect of an image the daemon lacks, and a pull whose request times out.
export function createStubPullDocker(
  directory: string,
  options: Readonly<StubPullDockerOptions> = {},
): StubBin {
  const pulls = `${directory}/.docker-pulls`;

  const failures = Object.entries(options.failedPulls ?? {}).map(
    ([image, count]) =>
      `    ${toShellArg(image)}) if [ "$pulled" -le ${count} ]; then echo ${toShellArg(formatStubPullError(image))} >&2; exit 1; fi ;;`,
  );

  return createStubBin(directory, 'docker', {
    script: [
      '#!/bin/bash',
      'case "$1" in',
      '  image) echo "Error response from daemon: No such image: $5" >&2; exit 1 ;;',
      '  pull)',
      `    echo "$3" >> ${toShellArg(pulls)}`,
      `    pulled=$(grep -cxF -- "$3" ${toShellArg(pulls)})`,
      '    case "$3" in',
      ...failures,
      '    esac',
      '    echo "$3" ;;',
      `  build) echo sha256:${'b'.repeat(64)} ;;`,
      '  tag | save | rmi) ;;',
      '  *) echo "unexpected: docker $*" >&2; exit 97 ;;',
      'esac',
      '',
    ].join('\n'),
  });
}

// What docker 29.8.2 prints for a pull of the image whose request to the registry times out, here
// with the address of Main run 52049451390's timeout. containerd names a Docker Hub image in full,
// with library/ before a bare name, and asks for the digest when the image pins one.
export function formatStubPullError(image: string): string {
  const groups = imagePattern.exec(image)?.groups ?? {};
  const path = groups['path'] ?? image;
  const pinned = image.slice(image.indexOf(path) + path.length);
  const asked = groups['digest'] ?? groups['tag'] ?? 'latest';
  const host = groups['host'];

  if (host !== undefined) {
    return formatTimeout(`${host}/${path}${pinned}`, host, path, asked);
  }

  const hubPath = path.includes('/') ? path : `library/${path}`;

  return formatTimeout(`docker.io/${hubPath}${pinned}`, 'registry-1.docker.io', hubPath, asked);
}

// a registry host holds a dot or a port, or is localhost; the path runs to the tag or the digest
const imagePattern =
  /^(?:(?<host>[^/]*[.:][^/]*|localhost)\/)?(?<path>[^:@]+)(?::(?<tag>[^@]+))?(?:@(?<digest>.+))?$/u;

function formatTimeout(reference: string, api: string, path: string, asked: string): string {
  return `Error response from daemon: failed to resolve reference "${reference}": failed to do request: Head "https://${api}/v2/${path}/manifests/${asked}": dial tcp 184.195.94.126:443: i/o timeout`;
}
