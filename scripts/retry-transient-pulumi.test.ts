import { expect, test } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('retry-transient-pulumi-');
  const stubDirectory = join(temp.path, 'bin');
  const repo = join(temp.path, 'repo');

  await mkdir(repo);

  createStubBin(stubDirectory, 'sleep');

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'retry-transient-pulumi.sh'),
    commands: ['mktemp', 'rm', 'tee', 'grep', 'cat'],
    cwd: repo,
    repo,
    plan: join(temp.path, 'plan.json'),
  };
}

test('it passes a command that succeeds through once without a pause', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [{ args: [], stdout: 'Resources:\n    80 unchanged\n' }],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['bun', 'run', 'drift', '--', '--suppress-outputs'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'Resources:\n    80 unchanged\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([{ argv: ['bun', 'run', 'drift', '--', '--suppress-outputs'], cwd: ctx.repo }]);
});

test('it runs the command again in its directory after an acme server s 503', async () => {
  const ctx = await setupTest();

  const deployed = join(ctx.tempDirectory, 'deployed');

  await mkdir(deployed);

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stderr:
          ' ~  acme:index:Certificate nixie refreshing error:   sdk-v2/provider2.go:572: sdk.helper_schema: acme: error: 503 :: POST :: https://acme-v02.api.letsencrypt.org/acme/new-acct :: urn:ietf:params:acme:error:rateLimited :: Service busy; retry later.: provider=acme@0.18.0\n',
      },
      { args: [], stdout: 'Resources:\n    80 unchanged\n' },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['-C', deployed, 'bun', 'run', 'drift', '--', '--suppress-outputs'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      ' ~  acme:index:Certificate nixie refreshing error:   sdk-v2/provider2.go:572: sdk.helper_schema: acme: error: 503 :: POST :: https://acme-v02.api.letsencrypt.org/acme/new-acct :: urn:ietf:params:acme:error:rateLimited :: Service busy; retry later.: provider=acme@0.18.0\nResources:\n    80 unchanged\n',
    stderr:
      'retry-transient-pulumi: try 1 of 3 failed (exit 1) on an error a later try can pass; trying again in 60s\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    { argv: ['bun', 'run', 'drift', '--', '--suppress-outputs'], cwd: deployed },
    { argv: ['sleep', '60'], cwd: deployed },
    { argv: ['bun', 'run', 'drift', '--', '--suppress-outputs'], cwd: deployed },
  ]);
});

test('it writes only the last try s stdout to the out file after a failed plugin download', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 255,
        stdout: '{"diagnostics":[]}\n',
        stderr:
          "error: could not load provider for resource urn:pulumi:prod::geoff-cloud::acme:index/registration:Registration::nixie-acme: load plugin for acme provider 'urn:pulumi:prod::geoff-cloud::pulumi:providers:acme::letsencrypt': Could not automatically download and install resource plugin 'pulumi-resource-acme' at version v0.18.0: rate limit exceeded: 403 HTTP error fetching plugin from https://api.github.com/repos/pulumiverse/pulumi-acme/releases/tags/v0.18.0\n",
      },
      { args: [], stdout: '{"steps":[{"op":"same"}]}\n' },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['--out', ctx.plan, 'bun', 'run', '--silent', 'preview', '--', '--refresh', '--json'],
    env: { RETRY_DELAY: '5' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      "error: could not load provider for resource urn:pulumi:prod::geoff-cloud::acme:index/registration:Registration::nixie-acme: load plugin for acme provider 'urn:pulumi:prod::geoff-cloud::pulumi:providers:acme::letsencrypt': Could not automatically download and install resource plugin 'pulumi-resource-acme' at version v0.18.0: rate limit exceeded: 403 HTTP error fetching plugin from https://api.github.com/repos/pulumiverse/pulumi-acme/releases/tags/v0.18.0\nretry-transient-pulumi: try 1 of 3 failed (exit 255) on an error a later try can pass; trying again in 5s\n",
  });

  const plan = await readFile(ctx.plan, 'utf8');

  expect(plan).toBe('{"steps":[{"op":"same"}]}\n');

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    { argv: ['bun', 'run', '--silent', 'preview', '--', '--refresh', '--json'], cwd: ctx.repo },
    { argv: ['sleep', '5'], cwd: ctx.repo },
    { argv: ['bun', 'run', '--silent', 'preview', '--', '--refresh', '--json'], cwd: ctx.repo },
  ]);
});

test('it matches an error that a json preview writes only to the out file', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stdout:
          '{"diagnostics":[{"message":"acme: error: 503 :: POST :: https://acme-v02.api.letsencrypt.org/acme/new-acct :: urn:ietf:params:acme:error:rateLimited :: Service busy; retry later.","severity":"error"}]}\n',
      },
      { args: [], stdout: '{"steps":[{"op":"same"}]}\n' },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['--out', ctx.plan, 'bun', 'run', '--silent', 'preview', '--', '--refresh', '--json'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'retry-transient-pulumi: try 1 of 3 failed (exit 1) on an error a later try can pass; trying again in 60s\n',
  });

  const plan = await readFile(ctx.plan, 'utf8');

  expect(plan).toBe('{"steps":[{"op":"same"}]}\n');

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    { argv: ['bun', 'run', '--silent', 'preview', '--', '--refresh', '--json'], cwd: ctx.repo },
    { argv: ['sleep', '60'], cwd: ctx.repo },
    { argv: ['bun', 'run', '--silent', 'preview', '--', '--refresh', '--json'], cwd: ctx.repo },
  ]);
});

test('it runs a preview again after the 1password cli crashes in its output masking', async () => {
  const ctx = await setupTest();

  // the start of op 2.x's crash in a prod apply run, its stack cut after the masking frames
  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 2,
        stderr:
          'fatal error: concurrent map read and map write\n\ngoroutine 4313 [running]:\ninternal/runtime/maps.fatal({0x149c323?, 0x2c8967914550?})\ngo.1password.io/op/op-cli/command/subprocess/masking.matches.add(...)\n	/__w/op/op/op-cli/command/subprocess/masking/matcher.go:14\n',
      },
      { args: [], stdout: 'Resources:\n    80 unchanged\n' },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['bun', 'run', '--silent', 'preview', '--', '--refresh'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      'fatal error: concurrent map read and map write\n\ngoroutine 4313 [running]:\ninternal/runtime/maps.fatal({0x149c323?, 0x2c8967914550?})\ngo.1password.io/op/op-cli/command/subprocess/masking.matches.add(...)\n	/__w/op/op/op-cli/command/subprocess/masking/matcher.go:14\nResources:\n    80 unchanged\n',
    stderr:
      'retry-transient-pulumi: try 1 of 3 failed (exit 2) on an error a later try can pass; trying again in 60s\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    { argv: ['bun', 'run', '--silent', 'preview', '--', '--refresh'], cwd: ctx.repo },
    { argv: ['sleep', '60'], cwd: ctx.repo },
    { argv: ['bun', 'run', '--silent', 'preview', '--', '--refresh'], cwd: ctx.repo },
  ]);
});

test('it fails at once on another crash of the 1password cli whose stack shows its masking', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 2,
        stderr:
          'fatal error: out of memory\n\ngoroutine 31 [runnable]:\ngo.1password.io/op/op-cli/command/subprocess/masking.matches.add(...)\n',
      },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['bun', 'run', '--silent', 'preview', '--', '--refresh'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout:
      'fatal error: out of memory\n\ngoroutine 31 [runnable]:\ngo.1password.io/op/op-cli/command/subprocess/masking.matches.add(...)\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    { argv: ['bun', 'run', '--silent', 'preview', '--', '--refresh'], cwd: ctx.repo },
  ]);
});

test('it fails at once with the command s status on any other error', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 7,
        stderr: 'error: no changes were expected for preview but changes were proposed\n',
      },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['bun', 'run', 'drift', '--', '--suppress-outputs'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 7,
    stdout: 'error: no changes were expected for preview but changes were proposed\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([{ argv: ['bun', 'run', 'drift', '--', '--suppress-outputs'], cwd: ctx.repo }]);
});

test('it fails at once on an acme server s 429 rate limit', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stderr:
          'acme: error: 429 :: POST :: https://acme-v02.api.letsencrypt.org/acme/new-order :: urn:ietf:params:acme:error:rateLimited :: too many certificates (5) already issued for this exact set of identifiers in the last 168h0m0s\n',
      },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['bun', 'run', 'drift', '--', '--suppress-outputs'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout:
      'acme: error: 429 :: POST :: https://acme-v02.api.letsencrypt.org/acme/new-order :: urn:ietf:params:acme:error:rateLimited :: too many certificates (5) already issued for this exact set of identifiers in the last 168h0m0s\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([{ argv: ['bun', 'run', 'drift', '--', '--suppress-outputs'], cwd: ctx.repo }]);
});

test('it runs a preview again after a cloudflare api 504 to a get', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stderr:
          'preview error: error: [ERROR] GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c-1111-2222-3333-444455556666": 504 Gateway Timeout {"title":"Error 504: Gateway time-out","status":504}\n',
      },
      { args: [], stdout: '{"steps":[{"op":"same"}]}\n' },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['--out', ctx.plan, 'bun', 'run', '--silent', 'preview', '--', '--refresh', '--json'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'preview error: error: [ERROR] GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c-1111-2222-3333-444455556666": 504 Gateway Timeout {"title":"Error 504: Gateway time-out","status":504}\nretry-transient-pulumi: try 1 of 3 failed (exit 1) on an error a later try can pass; trying again in 60s\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    { argv: ['bun', 'run', '--silent', 'preview', '--', '--refresh', '--json'], cwd: ctx.repo },
    { argv: ['sleep', '60'], cwd: ctx.repo },
    { argv: ['bun', 'run', '--silent', 'preview', '--', '--refresh', '--json'], cwd: ctx.repo },
  ]);

  const plan = await readFile(ctx.plan, 'utf8');

  expect(plan).toBe('{"steps":[{"op":"same"}]}\n');
});

test('it runs a refresh again after a cloudflare api 502 to a get', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 255,
        stderr:
          '    error: failed to make http request: GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/identity_providers/9a8b7c6d": 502 Bad Gateway\n',
      },
      { args: [], stdout: 'Resources:\n    80 unchanged\n' },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['bun', 'run', 'refresh', '--', '--yes', '--skip-preview', '--suppress-outputs'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      '    error: failed to make http request: GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/identity_providers/9a8b7c6d": 502 Bad Gateway\nResources:\n    80 unchanged\n',
    stderr:
      'retry-transient-pulumi: try 1 of 3 failed (exit 255) on an error a later try can pass; trying again in 60s\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    {
      argv: ['bun', 'run', 'refresh', '--', '--yes', '--skip-preview', '--suppress-outputs'],
      cwd: ctx.repo,
    },
    { argv: ['sleep', '60'], cwd: ctx.repo },
    {
      argv: ['bun', 'run', 'refresh', '--', '--yes', '--skip-preview', '--suppress-outputs'],
      cwd: ctx.repo,
    },
  ]);
});

test('it matches a cloudflare api 503 that a json preview escapes in the out file', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stdout:
          '{"diagnostics":[{"message":"error: [ERROR] GET \\"https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/policies/7e6d5c4b\\": 503 Service Unavailable","severity":"error"}]}\n',
      },
      { args: [], stdout: '{"steps":[{"op":"same"}]}\n' },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['--out', ctx.plan, 'bun', 'run', '--silent', 'preview', '--', '--refresh', '--json'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'retry-transient-pulumi: try 1 of 3 failed (exit 1) on an error a later try can pass; trying again in 60s\n',
  });

  const plan = await readFile(ctx.plan, 'utf8');

  expect(plan).toBe('{"steps":[{"op":"same"}]}\n');

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    { argv: ['bun', 'run', '--silent', 'preview', '--', '--refresh', '--json'], cwd: ctx.repo },
    { argv: ['sleep', '60'], cwd: ctx.repo },
    { argv: ['bun', 'run', '--silent', 'preview', '--', '--refresh', '--json'], cwd: ctx.repo },
  ]);
});

test('it fails at once on a cloudflare api 5xx to a write', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stderr:
          'error: [ERROR] PUT "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c": 504 Gateway Timeout\n',
      },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['bun', 'run', 'drift', '--', '--suppress-outputs'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout:
      'error: [ERROR] PUT "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c": 504 Gateway Timeout\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([{ argv: ['bun', 'run', 'drift', '--', '--suppress-outputs'], cwd: ctx.repo }]);
});

test('it fails at once on a cloudflare api 4xx to a get', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stderr:
          'error: [ERROR] GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c": 403 Forbidden\n',
      },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['bun', 'run', 'drift', '--', '--suppress-outputs'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout:
      'error: [ERROR] GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c": 403 Forbidden\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([{ argv: ['bun', 'run', 'drift', '--', '--suppress-outputs'], cwd: ctx.repo }]);
});

test('it gives up with the last status after the attempts run out', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stderr:
          'acme: error: 503 :: POST :: x :: urn:ietf:params:acme:error:rateLimited :: Service busy; retry later.\n',
      },
      { args: [], exitCode: 255, stderr: 'acme: error: 502 :: POST :: x :: bad gateway\n' },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['bun', 'run', 'drift'],
    env: { RETRY_ATTEMPTS: '2' },
  });

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout:
      'acme: error: 503 :: POST :: x :: urn:ietf:params:acme:error:rateLimited :: Service busy; retry later.\nacme: error: 502 :: POST :: x :: bad gateway\n',
    stderr:
      'retry-transient-pulumi: try 1 of 2 failed (exit 1) on an error a later try can pass; trying again in 60s\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    { argv: ['bun', 'run', 'drift'], cwd: ctx.repo },
    { argv: ['sleep', '60'], cwd: ctx.repo },
    { argv: ['bun', 'run', 'drift'], cwd: ctx.repo },
  ]);
});

test('it rejects a bad attempt count with its usage', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', { answers: [] });

  const result = await runBashScript({
    ...ctx,
    args: ['bun', 'run', 'drift'],
    env: { RETRY_ATTEMPTS: '0' },
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: retry-transient-pulumi.sh [-C <dir>] [--out <file>] <command…>\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it rejects an option without a command with its usage', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['--out', ctx.plan], env: {} });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: retry-transient-pulumi.sh [-C <dir>] [--out <file>] <command…>\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
