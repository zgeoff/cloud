import type { RemoteRewrite } from './types.ts';

export function buildNetworkArguments(rewrite: RemoteRewrite | undefined): string[] {
  const isolation = [
    '-c',
    'credential.helper=',
    '-c',
    'core.askPass=',
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'protocol.allow=never',
    '-c',
    'protocol.https.allow=always',
    '-c',
    'http.followRedirects=false',
  ];

  return rewrite === undefined
    ? isolation
    : [
        ...isolation,
        '-c',
        'protocol.file.allow=always',
        '-c',
        `url.${rewrite.to}.insteadOf=${rewrite.from}`,
      ];
}
