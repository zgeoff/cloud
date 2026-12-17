import { expect, onTestFinished, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from '../run-process.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'install-atc-github-app-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  const secrets = join(directory, 'secrets');
  const tokens = join(directory, 'tokens');

  await mkdir(join(directory, 'bin'));
  await mkdir(secrets);
  await mkdir(tokens);

  // records each call; start publishes a token by rename, as the minter does, unless a marker
  // file of the case says the unit fails, is skipped, or keeps the token it had
  await writeFile(
    join(directory, 'bin', 'systemctl'),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$CASE/systemctl.log"
case "$*" in
  "cat atc-github-token.service") [ ! -e "$CASE/no-unit" ] ;;
  "start atc-github-token.service")
    [ ! -e "$CASE/mint-fails" ] || exit 1
    [ ! -e "$CASE/skipped" ] && [ ! -e "$CASE/same-token" ] || exit 0
    printf 'ghs_fixture.minted\\n' > "$CASE/tokens/.next"
    mv -T "$CASE/tokens/.next" "$CASE/tokens/token"
    ;;
  "show -P ConditionResult atc-github-token.service")
    if [ -e "$CASE/skipped" ]; then echo no; else echo yes; fi
    ;;
  *) echo "unexpected: $*" >&2; exit 97 ;;
esac
`,
  );

  await chmod(join(directory, 'bin', 'systemctl'), 0o755);

  // mountpoint -q exits 32 for a directory that is no mount point, as util-linux does
  await writeFile(
    join(directory, 'bin', 'mountpoint'),
    '#!/usr/bin/env bash\n[ ! -e "$CASE/not-mounted" ] || exit 32\n',
  );

  await chmod(join(directory, 'bin', 'mountpoint'), 0o755);

  const script = await readFile(new URL('install-atc-github-app.sh', import.meta.url));

  const runScript = (line: string) =>
    runProcess(['bash', '-s', '--', secrets, tokens], {
      stdin: Buffer.concat([script, Buffer.from(line)]),
      env: {
        PATH: `${join(directory, 'bin')}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
        HOME: directory,
        CASE: directory,
      },
    });

  return {
    directory,
    secrets,
    tokens,
    runScript,
    markCase: (name: string) => writeFile(join(directory, name), ''),
    readCalls: async () => {
      const exists = await Bun.file(join(directory, 'systemctl.log')).exists();

      return exists ? readFile(join(directory, 'systemctl.log'), 'utf8') : '';
    },
  };
}

test('it saves the line after the script as a root-only github-app.json and checks that the unit minted a new token', async () => {
  const ctx = await setupTest();

  const result = await ctx.runScript(
    '{"client_id":"Iv23fixture","installation_id":"4242","private_key":"fixture-key"}\n',
  );

  expect([result.exitCode, result.stdout.toString(), result.stderr.toString()]).toStrictEqual([
    0,
    `wrote ${ctx.secrets}/github-app.json\nok: atc-github-token published a new token\n`,
    '',
  ]);

  const saved = await readFile(join(ctx.secrets, 'github-app.json'), 'utf8');
  const status = await stat(join(ctx.secrets, 'github-app.json'));

  expect(saved).toBe(
    '{"client_id":"Iv23fixture","installation_id":"4242","private_key":"fixture-key"}\n',
  );

  expect((status.mode & 0o777).toString(8)).toBe('400');

  const secretFiles = await readdir(ctx.secrets);

  expect(secretFiles).toStrictEqual(['github-app.json']);

  const calls = await ctx.readCalls();

  expect(calls).toBe(
    'cat atc-github-token.service\nstart atc-github-token.service\nshow -P ConditionResult atc-github-token.service\n',
  );
});

test('it keeps an App file that exists and mints again', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.secrets, 'github-app.json'), 'kept\n', { mode: 0o400 });
  await writeFile(join(ctx.tokens, 'token'), 'ghs_fixture.old\n');

  const result = await ctx.runScript('\n');

  expect([result.exitCode, result.stdout.toString(), result.stderr.toString()]).toStrictEqual([
    0,
    `skip: ${ctx.secrets}/github-app.json exists\nok: atc-github-token published a new token\n`,
    '',
  ]);

  const kept = await readFile(join(ctx.secrets, 'github-app.json'), 'utf8');

  expect(kept).toBe('kept\n');
});

test('it starts no mint when no App file came and none exists', async () => {
  const ctx = await setupTest();
  const result = await ctx.runScript('\n');

  expect([result.exitCode, result.stderr.toString()]).toStrictEqual([
    1,
    `no App file came on stdin, and ${ctx.secrets}/github-app.json is missing\n`,
  ]);

  const secretFiles = await readdir(ctx.secrets);

  expect(secretFiles).toStrictEqual([]);

  const calls = await ctx.readCalls();

  expect(calls).toBe('cat atc-github-token.service\n');
});

test('it writes nothing when the secrets directory is no mount point', async () => {
  const ctx = await setupTest();

  await ctx.markCase('not-mounted');

  const result = await ctx.runScript(
    '{"client_id":"Iv23fixture","installation_id":"4242","private_key":"fixture-key"}\n',
  );

  expect([result.exitCode, result.stderr.toString()]).toStrictEqual([
    1,
    `${ctx.secrets} is not a mount point; nothing written\n`,
  ]);

  const secretFiles = await readdir(ctx.secrets);

  expect(secretFiles).toStrictEqual([]);
});

test('it writes nothing and asks for a switch when the host has no minter unit yet', async () => {
  const ctx = await setupTest();

  await ctx.markCase('no-unit');

  const result = await ctx.runScript(
    '{"client_id":"Iv23fixture","installation_id":"4242","private_key":"fixture-key"}\n',
  );

  expect([result.exitCode, result.stderr.toString()]).toStrictEqual([
    1,
    'the host has no atc-github-token unit yet: switch it to a revision that has one, then rerun\n',
  ]);

  const secretFiles = await readdir(ctx.secrets);

  expect(secretFiles).toStrictEqual([]);
});

test.each([
  [
    'the unit fails',
    'mint-fails',
    'the mint failed; read journalctl -u atc-github-token.service\n',
  ],
  [
    'systemd skips the unit',
    'skipped',
    'systemd skipped the mint, since atc-github-token.service sees no App file\n',
  ],
])('it fails when %s', async (_label: string, marker: string, message: string) => {
  const ctx = await setupTest();

  await writeFile(join(ctx.tokens, 'token'), 'ghs_fixture.old\n');

  await ctx.markCase(marker);

  const result = await ctx.runScript(
    '{"client_id":"Iv23fixture","installation_id":"4242","private_key":"fixture-key"}\n',
  );

  expect([result.exitCode, result.stderr.toString()]).toStrictEqual([1, message]);
});

test('it fails when the unit leaves the token it had', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.tokens, 'token'), 'ghs_fixture.old\n');

  await ctx.markCase('same-token');

  const result = await ctx.runScript(
    '{"client_id":"Iv23fixture","installation_id":"4242","private_key":"fixture-key"}\n',
  );

  expect([result.exitCode, result.stderr.toString()]).toStrictEqual([
    1,
    `the mint published no new token in ${ctx.tokens}\n`,
  ]);
});
