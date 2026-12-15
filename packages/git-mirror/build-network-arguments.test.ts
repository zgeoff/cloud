import { expect, test } from 'bun:test';
import { buildNetworkArguments } from './build-network-arguments.ts';

test('#buildNetworkArguments isolates git from credentials and hooks and allows https alone', () => {
  expect(buildNetworkArguments(undefined)).toStrictEqual([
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
  ]);
});

test('#buildNetworkArguments adds the file protocol and the rewrite for a test fixture', () => {
  expect(
    buildNetworkArguments({ from: 'https://github.com/', to: '/fixtures/' }).slice(-4),
  ).toStrictEqual([
    '-c',
    'protocol.file.allow=always',
    '-c',
    'url./fixtures/.insteadOf=https://github.com/',
  ]);
});
