// with-fixture-images.sh itself, so this runs outside it; the first two cases build the images.
import { expect, test } from 'bun:test';
import { mkdir, readFile, readdir, symlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { z } from 'zod';
import { readVersionPin } from '../../../read-version-pin.ts';
import { toShellArg } from '../../../to-shell-arg.ts';
import { runChecked } from '../run-checked.ts';
import { startStubGitHubEnterprise } from '../start-stub-github-enterprise.ts';

async function setupTest() {
  const tree = createTempDir('with-fixture-images-').path;
  const wrapper = join(import.meta.dir, 'with-fixture-images.sh');

  await mkdir(join(tree, 'home'));
  await mkdir(join(tree, 'tmp'));
  await mkdir(join(tree, 'bun'));
  await symlink(process.execPath, join(tree, 'bun/bun'));

  return {
    tree,
    wrapper,

    // a folder of bun alone, for the wrapper's release download
    bunDirectory: join(tree, 'bun'),
    release: await readVersionPin(
      join(import.meta.dir, '../../../../images/atc-gateway/versions.env'),
      'ATC_RELEASE',
    ),

    // the wrapper run with an environment of the case's own, around `touch <tree>/ran`
    command: (...env: readonly string[]) => [
      'env',
      '-i',
      `HOME=${join(tree, 'home')}`,
      `TMPDIR=${join(tree, 'tmp')}`,
      ...env,
      'bash',
      '-c',
      'source "$1"; with_fixture_images touch "$2/ran"',
      '_',
      wrapper,
      tree,
    ],

    // the failed build's report, which holds gh's own message
    failedBuild:
      'FAIL the images did not build from the pinned, checked binary and pinned bases\n    release not found\n',
  };
}

// The command checks that both images exist while it runs, then exits 7. The run id is random, so
// the case reads it from the output, then compares the whole output with it.
test('it runs the command with both images built then removes them and returns its status', async () => {
  const ctx = await setupTest();

  const result = await run(
    [
      'bash',
      ctx.wrapper,
      'bash',
      '-c',
      `docker image inspect "$FIXTURE_GATEWAY_IMAGE" "$FIXTURE_BACKUP_IMAGE" > /dev/null &&
    echo "run=$FIXTURE_RUN gateway=$FIXTURE_GATEWAY_IMAGE backup=$FIXTURE_BACKUP_IMAGE"; exit 7`,
    ],

    // a job that keeps the images for its push sets this, and this case keeps none
    { env: { KEEP_FIXTURE_IMAGES_TO: '' } },
  );

  const runID = /^run=(?<id>[0-9a-f]{8}) /mu.exec(result.stdout)?.groups?.['id'];

  expect(runID, `no run id in the output: ${result.stdout}`).toBeString();

  expect(result).toStrictEqual({
    exitCode: 7,
    stdout: `built atc-gateway:fixture-${runID} and atc-gateway-backup:fixture-${runID}\nrun=${runID} gateway=atc-gateway:fixture-${runID} backup=atc-gateway-backup:fixture-${runID}\n`,
    stderr: '',
  });

  const left = await Promise.all(
    ['atc-gateway', 'atc-gateway-backup'].map((image) =>
      runChecked(['docker', 'images', '-q', '--filter', `reference=${image}:fixture-${runID}`]),
    ),
  );

  expect(left.map((listing) => listing.stdout)).toStrictEqual(['', '']);
});

// The kept file holds both images under the names the store job pushes from, and the command still
// runs against the fixture images.
test('it saves both images under the names of the store job when asked to keep them', async () => {
  const ctx = await setupTest();

  const kept = join(ctx.tree, 'kept.tar');

  const result = await run(['bash', ctx.wrapper, 'true'], {
    env: { KEEP_FIXTURE_IMAGES_TO: kept },
  });

  expect(result.exitCode, result.stdout + result.stderr).toBe(0);

  const manifest = await runChecked(['tar', '-xOf', kept, 'manifest.json']);

  const imageSchema = z.object({ RepoTags: z.array(z.string()) });
  const parsed: unknown = JSON.parse(manifest.stdout);

  const tags = z
    .array(imageSchema)
    .parse(parsed)
    .flatMap((image) => image.RepoTags);

  expect(tags.toSorted()).toStrictEqual([
    'cloud/atc-gateway-backup-image:latest',
    'cloud/atc-gateway-image:latest',
  ]);

  const left = await runChecked([
    'docker',
    'images',
    '-q',
    '--filter',
    'reference=cloud/atc-gateway*-image',
  ]);

  expect(left.stdout).toBe('');
});

// The docker on PATH fails the first pull of each base, as Main run 52049451390's build failed, and
// builds nothing, so the case needs no daemon and fetches no package. sleep only records.
test('it pulls each base again after a pull the registry fails, then builds on it', async () => {
  const ctx = await setupTest();

  const pins = join(import.meta.dir, '../../../../images/atc-gateway/versions.env');

  const base = await readVersionPin(pins, 'BASE_IMAGE');
  const restic = await readVersionPin(pins, 'RESTIC_IMAGE');

  const bin = join(ctx.tree, 'bin');
  const log = join(ctx.tree, 'calls');

  // docker 29.8.2's messages, checked 2026-12-27, for an image the daemon lacks and a pull whose
  // request fails, here with Main run 52049451390's timeout; containerd names Docker Hub in full
  const timeout = 'dial tcp 184.195.94.126:443: i/o timeout';

  const baseTimeout =
    `Error response from daemon: failed to resolve reference "${base}": failed to do request: ` +
    `Head "https://gcr.io/v2/distroless/cc-debian12/manifests/${base.split('@')[1]}": ${timeout}`;

  const resticTimeout =
    `Error response from daemon: failed to resolve reference "docker.io/${restic}": failed to do ` +
    `request: Head "https://registry-1.docker.io/v2/restic/restic/manifests/${restic.split('@')[1]}": ${timeout}`;

  createStubBin(bin, 'docker', {
    script: [
      '#!/bin/bash',
      `echo "docker $*" >> ${toShellArg(log)}`,
      'case "$1 $2" in',
      '"image inspect") echo "Error response from daemon: No such image: $5" >&2; exit 1 ;;',
      `"pull --quiet") if [ "$(grep -cxF "docker $*" ${toShellArg(log)})" -le 1 ]; then`,
      `  case "$3" in ${toShellArg(base)}) echo ${toShellArg(baseTimeout)} ;; *) echo ${toShellArg(resticTimeout)} ;; esac >&2`,
      '  exit 1',
      'fi; echo "$3" ;;',
      `"build -q") echo sha256:${'b'.repeat(64)} ;;`,
      'esac',
      '',
    ].join('\n'),
  });

  createStubBin(bin, 'sleep', { script: `#!/bin/sh\necho "sleep $*" >> ${toShellArg(log)}\n` });

  const result = await run(['bash', ctx.wrapper, 'true'], {
    env: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, KEEP_FIXTURE_IMAGES_TO: '' },
  });

  expect(result.exitCode, result.stdout + result.stderr).toBe(0);

  expect(result.stdout).toMatch(
    /^built atc-gateway:fixture-[0-9a-f]{8} and atc-gateway-backup:fixture-[0-9a-f]{8}\n$/u,
  );

  const logged = await readFile(log, 'utf8');

  const calls = logged
    .split('\n')
    .filter((line) => line.startsWith('docker pull') || line.startsWith('sleep'));

  expect(calls).toStrictEqual([
    `docker pull --quiet ${base}`,
    'sleep 10',
    `docker pull --quiet ${base}`,
    `docker pull --quiet ${restic}`,
    'sleep 10',
    `docker pull --quiet ${restic}`,
  ]);
});

// gh reaches only the loopback stand-in, whose repo has no release. gh sends its two lookups at
// once, so the requests are sorted, and the release tag's slash is escaped as gh escapes it.
test('it reports a failed build with its log and runs nothing', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.tree, 'gh'));
  await mkdir(join(ctx.tree, 'no-certs'));

  const stub = await startStubGitHubEnterprise(ctx.tree);

  stub.github.repos.seed({ fullName: 'zgeoff/atc' });
  stub.github.tokens.seed({ token: 'ghp_kiln', user: 'mira' });

  const result = await run(
    ctx.command(
      `PATH=${ctx.bunDirectory}:/usr/bin:/bin`,
      `GH_CONFIG_DIR=${join(ctx.tree, 'gh')}`,
      'GH_TELEMETRY=0',
      'DO_NOT_TRACK=1',
      'GH_NO_UPDATE_NOTIFIER=1',
      `GH_HOST=${stub.host}`,
      'GH_ENTERPRISE_TOKEN=ghp_kiln',
      `SSL_CERT_FILE=${stub.certificate}`,
      `SSL_CERT_DIR=${join(ctx.tree, 'no-certs')}`,
    ),
  );

  expect(result).toStrictEqual({ exitCode: 1, stdout: ctx.failedBuild, stderr: '' });

  expect(
    stub.github.requests.map((sent) => `${sent.method} ${sent.path}`).toSorted(),
  ).toStrictEqual([
    `GET /api/v3/repos/zgeoff/atc/releases/tags/${ctx.release.replaceAll('/', '%2F')}`,
    'POST /api/graphql',
  ]);

  const lookup: unknown = JSON.parse(
    stub.github.requests.find((sent) => sent.path === '/api/graphql')?.body ?? '',
  );

  expect(lookup).toMatchObject({
    query: expect.toStartWith('query RepositoryReleaseByTag('),
    variables: { tagName: ctx.release },
  });

  const entries = await readdir(ctx.tree);

  expect(entries).not.toContain('ran');
});

// the case passes none of the three opt-outs, so the ones gh receives are the helper's own; the
// stand-in's answer is gh's for a missing release, which start-stub-github-enterprise.test.ts pins
// against the real gh
test('it runs the release fetch with ghs telemetry and update check off', async () => {
  const ctx = await setupTest();

  const bin = join(ctx.tree, 'bin');

  const gh = createStubBin(bin, 'gh', {
    answers: [{ args: ['release', 'download'], stderr: 'release not found\n', exitCode: 1 }],
    recordEnv: ['GH_TELEMETRY', 'DO_NOT_TRACK', 'GH_NO_UPDATE_NOTIFIER'],
  });

  const result = await run(ctx.command(`PATH=${bin}:${ctx.bunDirectory}:/usr/bin:/bin`));

  expect(result).toStrictEqual({ exitCode: 1, stdout: ctx.failedBuild, stderr: '' });

  const calls = gh.readCalls();
  const directories = calls.map((call) => call.argv.at(-1) ?? '');

  expect(calls.map((call) => ({ argv: call.argv.slice(0, -1), env: call.env }))).toStrictEqual([
    {
      argv: [
        'release',
        'download',
        ctx.release,
        '-R',
        'zgeoff/atc',
        '-p',
        'atc-gateway-linux-x64',
        '-p',
        'SHA256SUMS',
        '-D',
      ],
      env: { GH_TELEMETRY: '0', DO_NOT_TRACK: '1', GH_NO_UPDATE_NOTIFIER: '1' },
    },
  ]);

  // the fetch downloads into its own mktemp directory under TMPDIR
  expect(
    directories.map((path) => ({ parent: dirname(path), name: basename(path) })),
  ).toStrictEqual([{ parent: join(ctx.tree, 'tmp'), name: expect.toStartWith('tmp.') }]);

  const entries = await readdir(ctx.tree);

  expect(entries).not.toContain('ran');
});
