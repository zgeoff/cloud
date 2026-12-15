import type { ServerConfig } from '@boxxy/server';

// The bwrap call that each evaluator runs under, so a draft reaches no network and no file but
// the system libraries, the runtime and the install. Bun 1.4.4 aborts at start with no /proc, so
// it mounts a fresh one, which the pod's unmasked /proc in its own user namespace allows.
export function buildEvaluatorCommandPrefix(
  installFolder: string,
): NonNullable<ServerConfig['evaluatorCommandPrefix']> {
  return ({ runtime }) => [
    ...['bwrap', '--unshare-all', '--die-with-parent', '--new-session'],
    ...['--ro-bind', '/usr', '/usr'],
    ...['--symlink', 'usr/lib', '/lib'],
    ...['--symlink', 'usr/lib64', '/lib64'],
    ...['--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp'],
    ...['--ro-bind', runtime, runtime],
    ...['--ro-bind', installFolder, installFolder],
  ];
}
