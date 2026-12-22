import { expect, mock, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { checkProvider } from './check-provider.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

// A provider whose committed client is what the generator prints, and Go tools that all pass, less
// the answers a test gives by the tool's name.
async function setupTest() {
  const provider = createTempDir('check-provider-').path;
  const client = join(provider, 'internal/onidelapi');
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  await mkdir(client, { recursive: true });
  await writeFile(join(client, 'onidelapi.gen.go'), 'package onidelapi\n');

  const passing: Readonly<Record<string, StubAnswer>> = {
    'go list': { stdout: '1.99.2\n' },
    'oapi-codegen': { stdout: 'package onidelapi\n' },
    gofmt: {},
    'go vet': {},
    'golangci-lint': { stdout: '0 issues.\n' },
    deadcode: {},
    'go test': { stdout: 'ok provider\n' },
  };

  return {
    provider,

    // every call of a passing check, in order
    steps: [
      { command: 'go list -m -f {{.GoVersion}}', cwd: '' },
      {
        command:
          'env GOTOOLCHAIN=go1.99.2 go tool -modfile=../../tools.mod oapi-codegen -config oapi-codegen.yaml ../../spec/onidel.yaml',
        cwd: 'internal/onidelapi',
      },
      { command: 'env GOTOOLCHAIN=go1.99.2 gofmt -l .', cwd: '' },
      { command: 'env GOTOOLCHAIN=go1.99.2 go vet ./...', cwd: '' },
      {
        command: 'env GOTOOLCHAIN=go1.99.2 go tool -modfile=tools.mod golangci-lint run ./...',
        cwd: '',
      },
      {
        command: 'env GOTOOLCHAIN=go1.99.2 go tool -modfile=tools.mod deadcode -test ./...',
        cwd: '',
      },
      { command: 'env GOTOOLCHAIN=go1.99.2 go test -race ./...', cwd: '' },
    ],
    check: async (answers: Readonly<Record<string, StubAnswer>> = {}) => {
      const runner = buildStubRunner((call) => {
        const line = call.argv.join(' ');
        const tool = Object.keys(passing).find((name) => line.includes(name)) ?? '';

        return answers[tool] ?? passing[tool];
      });

      const exitCode = await checkProvider({
        provider,
        runAttached: runner.run,
        printOut,
        printErr,
      });

      return {
        output: {
          exitCode,
          stdout: printOut.mock.calls.flat().join(''),
          stderr: printErr.mock.calls.flat().join(''),
        },
        calls: runner.calls.map((call) => ({
          command: call.argv.join(' '),
          cwd: relative(provider, call.options.cwd ?? ''),
        })),
      };
    },
  };
}

test('it runs each check in order on the go version that go.mod names', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.provider, 'go.mod'), 'module example\n');

  const result = await ctx.check();

  expect(result).toStrictEqual({
    output: { exitCode: 0, stdout: '0 issues.\nok provider\n', stderr: '' },
    calls: ctx.steps,
  });
});

test('it passes with no call on a tree without a go module', async () => {
  const ctx = await setupTest();
  const result = await ctx.check();

  expect(result).toStrictEqual({ output: { exitCode: 0, stdout: '', stderr: '' }, calls: [] });
});

test.each([
  {
    finding: 'a stale client',
    answers: { 'oapi-codegen': { stdout: 'package changed\n' } },
    stderr:
      'internal/onidelapi/onidelapi.gen.go is stale: run go generate ./internal/onidelapi in provider/\n',
    stdout: '',
    ran: 2,
  },
  {
    finding: 'an unformatted file',
    answers: { gofmt: { stdout: 'a.go\nb.go\n' } },
    stderr: 'gofmt would change:\na.go\nb.go\n',
    stdout: '',
    ran: 3,
  },
  {
    finding: 'an unreachable function that deadcode exits 0 on',
    answers: { deadcode: { stdout: 'a.go:3:6: unreachable func: old\n' } },
    stderr: 'deadcode found unreachable functions:\na.go:3:6: unreachable func: old\n',
    stdout: '0 issues.\n',
    ran: 6,
  },
])('it fails on $finding and runs no later check', async (row) => {
  const ctx = await setupTest();

  await writeFile(join(ctx.provider, 'go.mod'), 'module example\n');

  const result = await ctx.check(row.answers);

  expect(result).toStrictEqual({
    output: { exitCode: 1, stdout: row.stdout, stderr: row.stderr },
    calls: ctx.steps.slice(0, row.ran),
  });
});

test.each([
  { tool: 'go list', stdout: '', ran: 1 },
  { tool: 'oapi-codegen', stdout: '', ran: 2 },
  { tool: 'gofmt', stdout: '', ran: 3 },
  { tool: 'go vet', stdout: '', ran: 4 },
  { tool: 'golangci-lint', stdout: '', ran: 5 },
  { tool: 'deadcode', stdout: '0 issues.\n', ran: 6 },
  { tool: 'go test', stdout: '0 issues.\n', ran: 7 },
])('it stops with the exit code and the error of a failed $tool', async (row) => {
  const ctx = await setupTest();

  await writeFile(join(ctx.provider, 'go.mod'), 'module example\n');

  const result = await ctx.check({ [row.tool]: { exitCode: 5, stderr: 'the tool failed\n' } });

  expect(result).toStrictEqual({
    output: { exitCode: 5, stdout: row.stdout, stderr: 'the tool failed\n' },
    calls: ctx.steps.slice(0, row.ran),
  });
});
