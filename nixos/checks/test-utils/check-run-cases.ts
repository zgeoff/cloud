// The tests of the runner of the NixOS checks' cases: of renderCases, the command that runs what it
// renders, and run-cases.ts. test-utils-check.nix runs this file with `bun test`, with
// FIXTURES_FILE naming the commands and values it built. It imports only bun:test and node:*.
import { expect, onTestFinished, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function setupTest() {
  const directory = mkdtempSync(join(tmpdir(), 'run-cases-'));

  onTestFinished(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const parsed: unknown = JSON.parse(readFileSync(String(process.env['FIXTURES_FILE']), 'utf8'));

  const fixtures = new Map<string, unknown>(Object.entries(parsed ?? {}));

  const readFixture = (name: string): unknown => fixtures.get(name);
  const readLog = (name: string): string => readFileSync(join(directory, name), 'utf8').trimEnd();

  // the output goes to a file, so a process a case left running cannot hold this run open
  const runFixture = (name: string) => {
    const command = String(readFixture(name));

    const run = spawnSync('timeout', ['20', 'bash', '-c', `{ ${command}; } > out 2>&1`], {
      cwd: directory,
      env: { ...process.env, log: directory },
    });

    const output = readLog('out');

    const results = [
      ...output.matchAll(/^(?<mark>✓|✗|\(pass\)|\(fail\)) (?<title>.+) \[[\d.]+m?s\]$/gmu),
    ].map((line) => {
      const passed = line.groups?.['mark'] === '✓' || line.groups?.['mark'] === '(pass)';
      const outcome = passed ? 'pass' : 'fail';

      return `${outcome} ${line.groups?.['title']}`;
    });

    return { report: { status: run.status, results }, output };
  };

  return { directory, readFixture, readLog, runFixture };
}

test("it renderCases runs each case's script in a fresh directory of its own, under its title", () => {
  const ctx = setupTest();
  const run = ctx.runFixture('rendered');

  expect(run.report).toStrictEqual({
    status: 0,
    results: ['pass it writes where it runs', 'pass it writes where it runs, again'],
  });

  expect(ctx.readLog('first-listing')).toBe('');
  expect(ctx.readLog('first-heredoc')).toBe('kept at the start of its line');
  expect(ctx.readLog('first-dir')).not.toBe(ctx.readLog('second-dir'));
  expect(ctx.readLog('first-dir')).not.toBe(ctx.directory);
});

test('it renderCases fails the run for a case whose assertion fails, and passes the cases around it', () => {
  const ctx = setupTest();
  const run = ctx.runFixture('failing');

  expect(run.report).toStrictEqual({
    status: 1,
    results: ['pass it passes before', 'fail it asserts two values equal', 'pass it passes after'],
  });

  expect(run.output).toContain('expected : two\nactual   : one\n');
  expect(run.output).toMatch(/failed at line \d+: assert_equal one two\n/u);
});

test('it renderCases ends a case at its first failing command', () => {
  const ctx = setupTest();
  const run = ctx.runFixture('errexit');

  expect(run.report).toStrictEqual({
    status: 1,
    results: ['fail it stops at the failing command'],
  });
});

test('it renderCases ends a case at the first unset variable and the first failing pipe stage', () => {
  const ctx = setupTest();
  const run = ctx.runFixture('strict');

  expect(run.report).toStrictEqual({
    status: 1,
    results: ['fail it reads an unset variable', 'fail it fails in a pipe'],
  });
});

test('it renderCases lets a case set an EXIT trap and leave a background process running', () => {
  const ctx = setupTest();

  // a runner that waited on the background process would outlast the run's 20 s timeout
  const run = ctx.runFixture('trap');

  // the runner kills what a case leaves running; this stops it if the runner did not
  spawnSync('kill', [ctx.readLog('pid')]);

  expect(run.report).toStrictEqual({
    status: 0,
    results: ['pass it sets a trap and starts a process'],
  });

  expect(ctx.readLog('trapped')).toBe('trapped');
});

test("it renderCases removes a case's directory that holds read-only folders", () => {
  const ctx = setupTest();
  const run = ctx.runFixture('readOnly');

  expect(run.report).toStrictEqual({ status: 0, results: ['pass it leaves read-only folders'] });
  expect(existsSync(ctx.readLog('dir'))).toBeFalse();
});

test('it renderCases fails a case that runs past its limit, and shows what it printed', () => {
  const ctx = setupTest();
  const run = ctx.runFixture('hung');

  expect(run.report).toStrictEqual({ status: 1, results: ['fail it hangs'] });
  expect(run.output).toContain('before the hang');
  expect(run.output).toContain('the case ran past its limit of 1 s');
});

test('it renderCases defines assert, which fails a command that fails and prints its exit status', () => {
  const ctx = setupTest();
  const run = ctx.runFixture('unmet');

  expect(run.report).toStrictEqual({ status: 1, results: ['fail it asserts a failing command'] });

  expect(run.output).toContain(
    '-- assertion failed --\nexpression : bash -c exit 3\nexpected : exit status 0\nactual   : exit status 3\n',
  );
});

test("it renderCases defines assert, which leaves the case's own variables to the command", () => {
  const ctx = setupTest();
  const run = ctx.runFixture('met');

  expect(run.report).toStrictEqual({
    status: 0,
    results: ['pass it asserts a function that reads the status of the case'],
  });
});

test('it renderCases sources each file of sources before the cases', () => {
  const ctx = setupTest();
  const run = ctx.runFixture('sourced');

  expect(run.report).toStrictEqual({ status: 0, results: ['pass it calls a sourced function'] });
});

test('it renderCases defines assert_within, which takes a whole number from low to high', () => {
  const ctx = setupTest();
  const run = ctx.runFixture('within');

  expect(run.report).toStrictEqual({
    status: 0,
    results: ['pass it takes the low bound', 'pass it takes the high bound'],
  });
});

test('it renderCases defines assert_within, which fails a value that is below, above or no number', () => {
  const ctx = setupTest();
  const run = ctx.runFixture('outside');

  expect(run.report).toStrictEqual({
    status: 1,
    results: [
      'fail it takes a value below',
      'fail it takes a value above',
      'fail it takes a word',
      'fail it takes an empty value',
    ],
  });
});

test('it renderCases rejects a title with an underscore', () => {
  const ctx = setupTest();
  const renders = ctx.readFixture('rendersUnderscore');

  expect(renders).toBeFalse();
});

test('it renderCases rejects a title that does not start with it', () => {
  const ctx = setupTest();
  const renders = ctx.readFixture('rendersWithoutIt');

  expect(renders).toBeFalse();
});

test('it renderCases rejects two cases with one title, where the second would replace the first', () => {
  const ctx = setupTest();
  const renders = ctx.readFixture('rendersTwice');

  expect(renders).toBeFalse();
});
