import { expect, test } from 'bun:test';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from '../run-bash-script.ts';

// writes the stand-in into the test's bin folder, which is the PATH of every call to it
async function setupTest() {
  const temp = createTempDir('create-stub-gh-');
  const stubDirectory = join(temp.path, 'bin');
  const calls = join(temp.path, 'calls');
  const responses = join(temp.path, 'responses');
  const createScript = join(temp.path, 'create.sh');
  const callScript = join(temp.path, 'call.sh');

  await writeFile(createScript, 'source "$1"\nshift\ncreate_stub_gh "$@"\n');
  await writeFile(callScript, 'gh "$@"\n');

  // each path is relative to the test's temp folder, or absolute
  const createStub = (bin: string, log: string, answers: string) =>
    runBashScript({
      script: createScript,
      args: [join(import.meta.dir, 'create-stub-gh.sh'), bin, log, answers],
      stubDirectory,
      tempDirectory: temp.path,
      commands: ['cat', 'chmod', 'realpath'],
      env: {},
    });

  const created = await createStub(stubDirectory, calls, responses);

  expect(created).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  return {
    tree: temp.path,
    calls,
    responses,
    createStub,
    runGh: (
      args: readonly string[],
      options: { readonly env?: Readonly<Record<string, string>>; readonly cwd?: string } = {},
    ) =>
      runBashScript({
        script: callScript,
        args,
        stubDirectory,
        tempDirectory: temp.path,
        commands: ['bash', 'cat', 'cp', 'jq'],
        env: {},
        ...options,
      }),
    readCalls: () => Bun.file(calls).text(),
  };
}

test('it answers a matching call with its stdout stderr and exit', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.responses,
    '{"argv": ["gh", "api", "repos/acme/widgets"], "stdout": "{\\"id\\":1}\\n", "stderr": "gh: warning\\n", "exit": 4}\n',
  );

  const result = await ctx.runGh(['api', 'repos/acme/widgets']);
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({ exitCode: 4, stdout: '{"id":1}\n', stderr: 'gh: warning\n' });
  expect(calls).toBe('["gh","api","repos/acme/widgets"]\n');
});

test('it exits 0 and prints nothing for a response that names only its argv', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.responses, '{"argv": ["gh", "api", "repos/acme/widgets"]}\n');

  const result = await ctx.runGh(['api', 'repos/acme/widgets']);
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
  expect(calls).toBe('["gh","api","repos/acme/widgets"]\n');
});

test('it matches any one argument at a null element', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.responses,
    '{"argv": ["gh", "release", "download", "v1.0.0", "-D", null], "stdout": "matched\\n"}\n',
  );

  const result = await ctx.runGh(['release', 'download', 'v1.0.0', '-D', '/work.1a2b']);
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'matched\n', stderr: '' });
  expect(calls).toBe('["gh","release","download","v1.0.0","-D","/work.1a2b"]\n');
});

test('it fails closed on a call longer than the recorded argv', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.responses,
    '{"argv": ["gh", "api", "repos/acme/widgets"], "stdout": "matched\\n"}\n',
  );

  const result = await ctx.runGh(['api', 'repos/acme/widgets', '--paginate']);
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: api repos/acme/widgets --paginate\n',
  });

  expect(calls).toBe('["gh","api","repos/acme/widgets","--paginate"]\n');
});

test('it fails closed on a call shorter than the recorded argv', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.responses,
    '{"argv": ["gh", "api", "repos/acme/widgets", null], "stdout": "matched\\n"}\n',
  );

  const result = await ctx.runGh(['api', 'repos/acme/widgets']);
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: api repos/acme/widgets\n',
  });

  expect(calls).toBe('["gh","api","repos/acme/widgets"]\n');
});

test('it matches a response whose environment the call runs with', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.responses,
    '{"argv": ["gh", "auth", "status"], "env": {"GH_TELEMETRY": "0", "DO_NOT_TRACK": "1"}, "stdout": "matched\\n"}\n',
  );

  const result = await ctx.runGh(['auth', 'status'], {
    env: { GH_TELEMETRY: '0', DO_NOT_TRACK: '1' },
  });

  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'matched\n', stderr: '' });
  expect(calls).toBe('["gh","auth","status"]\n');
});

test('it fails closed on a call without a variable the response names', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.responses,
    '{"argv": ["gh", "auth", "status"], "env": {"GH_TELEMETRY": "0", "DO_NOT_TRACK": "1"}, "stdout": "matched\\n"}\n',
  );

  const result = await ctx.runGh(['auth', 'status'], { env: { GH_TELEMETRY: '0' } });
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: auth status\n',
  });

  expect(calls).toBe('["gh","auth","status"]\n');
});

test('it fails closed on a call with another value of a variable the response names', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.responses,
    '{"argv": ["gh", "auth", "status"], "env": {"GH_TELEMETRY": "0"}, "stdout": "matched\\n"}\n',
  );

  const result = await ctx.runGh(['auth', 'status'], { env: { GH_TELEMETRY: '1' } });
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: auth status\n',
  });

  expect(calls).toBe('["gh","auth","status"]\n');
});

test('it copies each download into the directory after d', async () => {
  const ctx = await setupTest();

  const binary = join(ctx.tree, 'widget');
  const sums = join(ctx.tree, 'sums');
  const output = join(ctx.tree, 'out');

  await mkdir(output);
  await writeFile(binary, 'binary\n');
  await writeFile(sums, 'sums\n');

  await writeFile(
    ctx.responses,
    `${JSON.stringify({
      argv: ['gh', 'release', 'download', 'v1.0.0', '-R', 'acme/widgets', '-D', null],
      downloads: { 'widget-linux-x64': binary, SHA256SUMS: sums },
    })}\n`,
  );

  const result = await ctx.runGh([
    'release',
    'download',
    'v1.0.0',
    '-R',
    'acme/widgets',
    '-D',
    output,
  ]);

  const names = await readdir(output);
  const binaryText = await Bun.file(join(output, 'widget-linux-x64')).text();
  const sumsText = await Bun.file(join(output, 'SHA256SUMS')).text();
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
  expect(names.toSorted()).toStrictEqual(['SHA256SUMS', 'widget-linux-x64']);
  expect(binaryText).toBe('binary\n');
  expect(sumsText).toBe('sums\n');
  expect(calls).toBe(`["gh","release","download","v1.0.0","-R","acme/widgets","-D","${output}"]\n`);
});

test('it copies nothing into the directory after d on a call no response matches', async () => {
  const ctx = await setupTest();

  const binary = join(ctx.tree, 'widget');
  const output = join(ctx.tree, 'out');

  await mkdir(output);
  await writeFile(binary, 'binary\n');

  await writeFile(
    ctx.responses,
    `${JSON.stringify({
      argv: ['gh', 'release', 'download', 'v1.0.0', '-p', 'widget-linux-x64', '-D', null],
      downloads: { 'widget-linux-x64': binary },
    })}\n`,
  );

  const result = await ctx.runGh([
    'release',
    'download',
    'v1.0.0',
    '-p',
    'widget-darwin-arm64',
    '-D',
    output,
  ]);

  const names = await readdir(output);
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: `unexpected: release download v1.0.0 -p widget-darwin-arm64 -D ${output}\n`,
  });

  expect(names).toStrictEqual([]);

  expect(calls).toBe(
    `["gh","release","download","v1.0.0","-p","widget-darwin-arm64","-D","${output}"]\n`,
  );
});

test('it fails closed on a response with downloads for a call without d', async () => {
  const ctx = await setupTest();

  const binary = join(ctx.tree, 'widget');
  const elsewhere = join(ctx.tree, 'elsewhere');

  await mkdir(elsewhere);
  await writeFile(binary, 'binary\n');

  await writeFile(
    ctx.responses,
    `${JSON.stringify({
      argv: ['gh', 'release', 'download', 'v1.0.0'],
      downloads: { 'widget-linux-x64': binary },
    })}\n`,
  );

  const result = await ctx.runGh(['release', 'download', 'v1.0.0'], { cwd: elsewhere });
  const names = await readdir(elsewhere);
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'gh stand-in: the response has downloads but the call has no -D\n',
  });

  expect(names).toStrictEqual([]);
  expect(calls).toBe('["gh","release","download","v1.0.0"]\n');
});

test('it prints the bytes of the stdout file after stdout', async () => {
  const ctx = await setupTest();

  const body = join(ctx.tree, 'body');

  await writeFile(body, 'line one\nline two without a newline');

  await writeFile(
    ctx.responses,
    `${JSON.stringify({
      argv: ['gh', 'api', 'repos/acme/widgets'],
      stdout: 'head\n',
      stdout_file: body,
    })}\n`,
  );

  const result = await ctx.runGh(['api', 'repos/acme/widgets']);
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'head\nline one\nline two without a newline',
    stderr: '',
  });

  expect(calls).toBe('["gh","api","repos/acme/widgets"]\n');
});

test('it answers with the first response that matches', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.responses,
    `{"argv": ["gh", "api", "repos/acme/other"], "stdout": "other\\n"}
{"argv": ["gh", "api", null], "stdout": "first\\n"}
{"argv": ["gh", "api", "repos/acme/widgets"], "stdout": "second\\n", "exit": 1}
`,
  );

  const result = await ctx.runGh(['api', 'repos/acme/widgets']);
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'first\n', stderr: '' });
  expect(calls).toBe('["gh","api","repos/acme/widgets"]\n');
});

test('it fails closed with exit 97 on a call no response matches', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.responses,
    '{"argv": ["gh", "api", "repos/acme/widgets"], "stdout": "matched\\n"}\n',
  );

  const result = await ctx.runGh(['api', 'repos/acme/gadgets']);
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: api repos/acme/gadgets\n',
  });

  expect(calls).toBe('["gh","api","repos/acme/gadgets"]\n');
});

test('it fails closed with exit 97 when no responses file exists', async () => {
  const ctx = await setupTest();
  const result = await ctx.runGh(['auth', 'status']);
  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: auth status\n',
  });

  expect(calls).toBe('["gh","auth","status"]\n');
});

test('it appends each calls argv as one json line keeping spaces and quotes', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.calls, '["gh", "--version"]\n');

  const result = await ctx.runGh([
    'api',
    '-H',
    'Accept: application/vnd.github.raw',
    '--jq',
    '.[] | select(.name == "a b")',
    "it's",
    '',
  ]);

  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: `unexpected: api -H Accept: application/vnd.github.raw --jq .[] | select(.name == "a b") it's \n`,
  });

  expect(calls).toBe(
    `["gh", "--version"]
["gh","api","-H","Accept: application/vnd.github.raw","--jq",".[] | select(.name == \\"a b\\")","it's",""]
`,
  );
});

test('it reads the responses file at each call', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.responses,
    '{"argv": ["gh", "api", "repos/acme/widgets"], "stdout": "before\\n"}\n',
  );

  const before = await ctx.runGh(['api', 'repos/acme/widgets']);

  await writeFile(
    ctx.responses,
    '{"argv": ["gh", "api", "repos/acme/widgets"], "stdout": "after\\n"}\n',
  );

  const after = await ctx.runGh(['api', 'repos/acme/widgets']);
  const calls = await ctx.readCalls();

  expect(before).toStrictEqual({ exitCode: 0, stdout: 'before\n', stderr: '' });
  expect(after).toStrictEqual({ exitCode: 0, stdout: 'after\n', stderr: '' });
  expect(calls).toBe('["gh","api","repos/acme/widgets"]\n["gh","api","repos/acme/widgets"]\n');
});

test('it reads and logs through the absolute paths it was written with', async () => {
  const ctx = await setupTest();

  const elsewhere = join(ctx.tree, 'elsewhere');

  await mkdir(elsewhere);

  await ctx.createStub('bin', 'shared-calls', 'shared-responses');

  await writeFile(
    join(ctx.tree, 'shared-responses'),
    '{"argv": ["gh", "api", "repos/acme/widgets"], "stdout": "matched\\n"}\n',
  );

  const result = await ctx.runGh(['api', 'repos/acme/widgets'], { cwd: elsewhere });
  const calls = await Bun.file(join(ctx.tree, 'shared-calls')).text();
  const names = await readdir(elsewhere);

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'matched\n', stderr: '' });
  expect(calls).toBe('["gh","api","repos/acme/widgets"]\n');
  expect(names).toStrictEqual([]);
});
