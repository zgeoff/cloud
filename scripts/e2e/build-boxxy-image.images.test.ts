// The image run as the pod runs it. Docker's AppArmor profile and masked /proc stop bwrap, and on
// Ubuntu kernel.apparmor_restrict_unprivileged_userns must be 0, as the CI job sets it. Not covered:
// k3s, an agent session, a review or a merge. Run it through scripts/run-image-tests.ts.
import { expect, test } from 'bun:test';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { z } from 'zod';
import { createRunID } from '../src/test-utils/create-run-id.ts';
import { readRequiredEnv } from '../src/test-utils/read-required-env.ts';
import { registerDockerCleanup } from '../src/test-utils/register-docker-cleanup.ts';
import { runChecked } from '../src/test-utils/run-checked.ts';
import { startStubGitHubTokenAPI } from '../src/test-utils/start-stub-github-token-api.ts';

function setupTest() {
  const script = 'scripts/run-image-tests.ts';
  const image = readRequiredEnv('BOXXY_IMAGE', script);
  const name = `boxxy-image-${readRequiredEnv('BOXXY_RUN', script)}-${createRunID()}`;
  const tree = createTempDir('boxxy-image-').path;
  const repo = join(import.meta.dir, '../..');

  registerDockerCleanup({
    containers: [name, `${name}-github`],
    volumes: [`${name}-data`],
    networks: [`${name}-net`],
  });

  // made-up values for every variable the install reads, as the pod's Secret gives them
  const secretEnv = [
    'BOXXY_REPOS=acme/widgets',
    'BOXXY_OWNER_TOKEN=owner-token-image-test',
    'BOXXY_LEAD_AGENT_TOKEN=lead-agent-token-image-test',
    'BOXXY_DEPLOY_TOKEN=deploy-token-image-test',
    'BOXXY_GITHUB_APP_ID=424242',
    'BOXXY_GITHUB_APP_PRIVATE_KEY=app-key-image-test',
    'BOXXY_READ_APP_CLIENT_ID=Iv23liImageTestApp',
    'BOXXY_READ_APP_INSTALLATION_ID=91234567',
    'BOXXY_ATC_URL=http://127.0.0.1:9',
    'BOXXY_ATC_TOKEN=atc-token-image-test',
    'BOXXY_PEPYS_URL=http://127.0.0.1:9',
    'BOXXY_PEPYS_API_URL=http://127.0.0.1:9',
    'PEPYS_BOXXY_TOKEN=quay-ingest-token',
    'BOXXY_ATC_SKILLS_ROOT=/var/lib/boxxy-skills',
    'CLAUDE_CODE_OAUTH_TOKEN=claude-token-image-test',
    'NOSLOP_GITHUB_APP_ID=737373',
    'NOSLOP_GITHUB_APP_PRIVATE_KEY=noslop-key-image-test',
    'NOSLOP_GITHUB_APP_INSTALLATION_ID=818181',
    'BOXXY_IMPD_URL=https://127.0.0.1:9',
    'BOXXY_IMPD_TOKEN=impd-token-image-test',
    'BOXXY_IMP_AUDIENCE=boxxy.imp.example',
    'BOXXY_IMP_ISSUERS=[{"issuer":"imp-host-test","keys":[{"kty":"EC","crv":"P-256","x":"u8_A6Vi8NHgjsucmVwap6IwFZp9gweACQbkU7iN00c8","y":"QhpnP2KkHisKTOuBf4nBY3chK5MuQvPvy4nXa6qmBlE","kid":"imp-host-test-key-1","alg":"ES256","use":"sig"}],"retire":[]}]',
    'BOXXY_IMP_CALLERS=[]',
  ].flatMap((entry) => ['-e', entry]);

  // a volume owned by the image's nonroot uid, as the pod's fsGroup leaves it
  const createVolume = async () => {
    await runChecked(['docker', 'volume', 'create', `${name}-data`]);

    await runChecked([
      'docker',
      'run',
      '--rm',
      '--user',
      '0',
      '--entrypoint',
      'chown',
      '-v',
      `${name}-data:/data`,
      image,
      '65532:65532',
      '/data',
    ]);
  };

  // the status of one oRPC call as the CLI sends it, or curl's failure
  const callStatus = async (url: string, token: string, procedure: string, bodyFile: string) => {
    const headers = join(tree, `${token}.headers`);
    const answer = join(tree, 'answer');

    await writeFile(headers, `Authorization: Bearer ${token}\n`);
    await writeFile(answer, '');

    const result = await run([
      'curl',
      '-q',
      '--noproxy',
      '*',
      '-sS',
      '-o',
      answer,
      '-w',
      '%{http_code}',
      '-X',
      'POST',
      '-H',
      `@${headers}`,
      '-H',
      'Content-Type: application/json',
      '--data-binary',
      `@${bodyFile}`,
      `${url}/rpc/${procedure}`,
    ]);

    return { status: result.stdout, body: await readFile(answer, 'utf8') };
  };

  const readLogs = async () => {
    const logs = await run(['sh', '-c', 'docker logs "$1" 2>&1 | tail -20', 'sh', name]);

    return logs.stdout;
  };

  // waits for the owner's item list to answer 200, and returns the server's URL
  const waitUntilServing = async () => {
    const published = await runChecked(['docker', 'port', name, '8090/tcp']);

    const url = `http://127.0.0.1:${published.stdout.trim().split(':').at(-1)}`;
    const empty = join(tree, 'empty.json');

    await writeFile(empty, '{"json":{}}\n');

    await waitFor(
      async () => {
        const answer = await callStatus(url, 'owner-token-image-test', 'item/list', empty);

        if (answer.status !== '200') {
          throw new Error(`item/list answered ${answer.status}:\n${await readLogs()}`);
        }
      },
      { label: `${name} to answer an item list`, timeoutMs: 30_000 },
    );

    return { url, empty };
  };

  // what every case but the missing-variable one needs: the server on its volume, as the pod runs
  // it, with a made-up read App key, and the stand-in for GitHub's token endpoint on the case's
  // network
  const startServer = async () => {
    await createVolume();

    const github = join(tree, 'github');

    await mkdir(github);

    await startStubGitHubTokenAPI({
      directory: github,
      network: `${name}-net`,
      container: `${name}-github`,
      image,
    });

    const key = join(tree, 'read-app.pem');

    await runChecked([
      'openssl',
      'genpkey',
      '-algorithm',
      'RSA',
      '-pkeyopt',
      'rsa_keygen_bits:2048',
      '-out',
      key,
    ]);

    await chmod(tree, 0o755);

    const privateKey = await readFile(key, 'utf8');

    await runChecked([
      'docker',
      'run',
      '-d',
      '--name',
      name,
      '--read-only',
      '--tmpfs',
      '/tmp:uid=65532,gid=65532',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--security-opt',
      'seccomp=unconfined',
      '--security-opt',
      'apparmor=unconfined',
      '--security-opt',
      'systempaths=unconfined',
      '-v',
      `${name}-data:/data`,
      '--network',
      `${name}-net`,
      '-v',
      `${github}/ca.pem:/certs/github-ca.pem:ro`,
      '-e',
      'NODE_EXTRA_CA_CERTS=/certs/github-ca.pem',
      '-e',
      `BOXXY_READ_APP_PRIVATE_KEY=${privateKey.trimEnd()}`,
      '-p',
      '127.0.0.1::8090',
      ...secretEnv,
      image,
    ]);

    return waitUntilServing();
  };

  // a versions.put input of a deployment shaped as hq's, whose agent recipe runs on the atc
  // plug-in's worker
  const writePut = async () => {
    const path = join(tree, 'put.json');

    await runChecked(
      [
        'bun',
        '-e',
        `
          import { buildMockDeploymentFiles } from './src/test-utils/build-mock-deployment-files.ts';
          const files = buildMockDeploymentFiles(['Read', 'Bash', 'Edit']);
          await Bun.write(process.env.PUT_FILE, JSON.stringify({ json: { commit: 'c0ffee', files } }));
        `,
      ],
      { cwd: join(repo, 'deploy/boxxy'), env: { PUT_FILE: path } },
    );

    return path;
  };

  const readStoreInode = async () => {
    const inode = await runChecked([
      'docker',
      'run',
      '--rm',
      '--entrypoint',
      'stat',
      '-v',
      `${name}-data:/data`,
      image,
      '-c',
      '%i',
      '/data/store.db',
    ]);

    return inode.stdout;
  };

  return {
    tree,
    name,
    image,
    repo,
    createVolume,
    startServer,
    waitUntilServing,
    writePut,
    callStatus,
    readStoreInode,
    readLogs,

    // the image run as the pod runs it, with a shell in place of the server
    runInImage: (command: string) =>
      run([
        'docker',
        'run',
        '--rm',
        '--read-only',
        '--tmpfs',
        '/tmp:uid=65532,gid=65532',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--entrypoint',
        'sh',
        image,
        '-c',
        command,
      ]),
  };
}

test("it puts a deployment through the deploy caller's token", async () => {
  const ctx = setupTest();

  const server = await ctx.startServer();
  const put = await ctx.writePut();
  const answer = await ctx.callStatus(server.url, 'deploy-token-image-test', 'versions/put', put);

  // the server's log holds why the evaluator's sandbox stopped
  const logs = await ctx.readLogs();

  expect(answer.status, `versions.put answered: ${answer.status} ${answer.body}\n${logs}`).toBe(
    '200',
  );

  const recipe = z.object({ name: z.string() });
  const manifest = z.object({ recipes: z.array(recipe) });
  const schema = z.object({ json: z.object({ manifest }) });
  const body: unknown = JSON.parse(answer.body);
  const recipes = schema.parse(body).json.manifest.recipes.map((entry) => entry.name);

  expect(recipes.toSorted()).toStrictEqual(['build-v1', 'merge-v1', 'paths-v1', 'review-v1']);
});

test('it refuses the deploy caller an item list', async () => {
  const ctx = setupTest();

  const server = await ctx.startServer();

  const answer = await ctx.callStatus(
    server.url,
    'deploy-token-image-test',
    'item/list',
    server.empty,
  );

  expect(answer).toStrictEqual({
    status: '400',
    body: '{"json":{"defined":true,"code":"call_refused","message":"the deploy caller may call only versions.put","data":{"next":"boxxy --help","family":"refused"}}}',
  });
});

test('it keeps its store and its live version across a restart', async () => {
  const ctx = setupTest();

  const server = await ctx.startServer();
  const put = await ctx.writePut();
  const answer = await ctx.callStatus(server.url, 'deploy-token-image-test', 'versions/put', put);

  expect(answer.status, `versions.put answered: ${answer.status} ${answer.body}`).toBe('200');

  const file = join(ctx.tree, 'file.json');

  await writeFile(
    file,
    '{"json":{"type":"chore","key":"tidy-the-readme","title":"Tidy the README","fields":{"repo":"acme/widgets"}}}\n',
  );

  const before = await ctx.readStoreInode();

  await runChecked(['docker', 'restart', ctx.name]);

  const restarted = await ctx.waitUntilServing();
  const after = await ctx.readStoreInode();

  // the server puts its kept version again once it listens, so a filing can beat that put; the
  // server logs a refused replay of its kept version, which leaves it nothing to file against
  await waitFor(
    async () => {
      const filing = await ctx.callStatus(
        restarted.url,
        'owner-token-image-test',
        'item/file',
        file,
      );

      if (filing.status !== '200') {
        throw new Error(`item/file answered ${filing.status}:\n${await ctx.readLogs()}`);
      }
    },
    { label: `${ctx.name} to file an item`, timeoutMs: 30_000 },
  );

  expect(after).toBe(before);
});

test('it exits 1 and names each missing variable', async () => {
  const ctx = setupTest();

  await ctx.createVolume();

  const result = await run([
    'docker',
    'run',
    '--name',
    ctx.name,
    '--read-only',
    '--tmpfs',
    '/tmp:uid=65532,gid=65532',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '-v',
    `${ctx.name}-data:/data`,
    '-e',
    'BOXXY_REPOS=acme/widgets',
    ctx.image,
  ]);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "the boxxy server can't start without these variables, which are missing or empty: BOXXY_OWNER_TOKEN, BOXXY_LEAD_AGENT_TOKEN, BOXXY_DEPLOY_TOKEN, BOXXY_GITHUB_APP_ID, BOXXY_GITHUB_APP_PRIVATE_KEY, BOXXY_READ_APP_CLIENT_ID, BOXXY_READ_APP_INSTALLATION_ID, BOXXY_READ_APP_PRIVATE_KEY, BOXXY_ATC_URL, BOXXY_ATC_TOKEN, BOXXY_PEPYS_URL, BOXXY_PEPYS_API_URL, PEPYS_BOXXY_TOKEN, BOXXY_ATC_SKILLS_ROOT, CLAUDE_CODE_OAUTH_TOKEN, NOSLOP_GITHUB_APP_ID, NOSLOP_GITHUB_APP_PRIVATE_KEY, NOSLOP_GITHUB_APP_INSTALLATION_ID, BOXXY_IMPD_URL, BOXXY_IMPD_TOKEN, BOXXY_IMP_AUDIENCE, BOXXY_IMP_ISSUERS, BOXXY_IMP_CALLERS\n",
  });
});

test("it carries git, and noslop and Codex at the agent image's pins", async () => {
  const ctx = setupTest();

  const packageFile: unknown = await Bun.file(
    join(ctx.repo, 'images/agent/noslop/package.json'),
  ).json();

  const manifest = z
    .object({ dependencies: z.object({ '@noslop/cli': z.string() }) })
    .parse(packageFile);

  const dockerfile = await readFile(join(ctx.repo, 'images/agent/Dockerfile'), 'utf8');

  const codex = /^ARG CODEX_VERSION=(?<version>.*)$/mu.exec(dockerfile)?.groups?.['version'];

  const result = await ctx.runInImage(
    'git --version > /dev/null && noslop --version && codex --version',
  );

  // Codex warns on stderr that its home is under /tmp, so the case leaves stderr be
  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${manifest.dependencies['@noslop/cli']}\ncodex-cli ${codex}\n`,
    stderr: expect.toBeString(),
  });
});

test('it carries Claude Code on its PATH for noslop', async () => {
  const ctx = setupTest();

  const result = await ctx.runInImage('claude --version');

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: expect.toSatisfy((text: string) =>
      /^[0-9]+\.[0-9]+\.[0-9]+ \(Claude Code\)\n$/u.test(text),
    ),
    stderr: expect.toBeString(),
  });
});

test('it runs bwrap as its user', async () => {
  const ctx = setupTest();

  const result = await ctx.runInImage('id -u && bwrap --version');

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: expect.toSatisfy((text: string) =>
      /^65532\nbubblewrap [0-9]+\.[0-9]+\.[0-9]+\n$/u.test(text),
    ),
    stderr: expect.toBeString(),
  });
});
