// The stand-in for GitHub's installation token endpoint, against a client container on its network.
// It runs the boxxy image's bun, so images/boxxy/run-image-tests.sh runs it with the boxxy image
// test.
import { expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { z } from 'zod';
import { createRunID } from './create-run-id.ts';
import { readRequiredEnv } from './read-required-env.ts';
import { registerDockerCleanup } from './register-docker-cleanup.ts';
import { runChecked } from './run-checked.ts';
import { startStubGitHubTokenAPI } from './start-stub-github-token-api.ts';

async function setupTest() {
  const script = 'images/boxxy/run-image-tests.sh';
  const image = readRequiredEnv('BOXXY_IMAGE', script);
  const name = `stub-github-token-api-${readRequiredEnv('BOXXY_RUN', script)}-${createRunID()}`;
  const directory = join(createTempDir('stub-github-token-api-').path, 'stub');

  registerDockerCleanup({ containers: [name, `${name}-client`], networks: [`${name}-net`] });

  await mkdir(directory);
  await startStubGitHubTokenAPI({ directory, network: `${name}-net`, container: name, image });

  // one request from a client container on the stand-in's network that trusts its certificate;
  // returns the status, a space, then the body
  const callStub = async (method: string, path: string) => {
    const result = await runChecked([
      'docker',
      'run',
      '--rm',
      '--name',
      `${name}-client`,
      '--network',
      `${name}-net`,
      '--read-only',
      '-v',
      `${directory}/ca.pem:/certs/ca.pem:ro`,
      '-e',
      'NODE_EXTRA_CA_CERTS=/certs/ca.pem',
      '--entrypoint',
      'bun',
      image,
      '-e',
      `
        const response = await fetch('https://api.github.com${path}', { method: '${method}' });
        console.log(response.status + ' ' + (await response.text()));
      `,
    ]);

    return result.stdout.trimEnd();
  };

  return { name, callStub };
}

test('it mints a numbered token that expires an hour later for an installation', async () => {
  const ctx = await setupTest();
  const first = await ctx.callStub('POST', '/app/installations/91234567/access_tokens');
  const second = await ctx.callStub('POST', '/app/installations/91234567/access_tokens');

  const answers = [first, second].map((answer) => {
    const [status = ''] = answer.split(' ');

    const body = z
      .object({ token: z.string(), expires_at: z.iso.datetime() })
      .parse(JSON.parse(answer.slice(status.length + 1)));

    return { status, token: body.token, expiresAtMs: Date.parse(body.expires_at) };
  });

  // within a minute of an hour from now, so a slow client still passes
  expect(answers).toStrictEqual([
    { status: '201', token: 'ghs_stubImage1', expiresAtMs: expect.toBeNumber() },
    {
      status: '201',
      token: 'ghs_stubImage2',
      expiresAtMs: expect.toSatisfy((at: number) => at - Date.now() > 3_540_000),
    },
  ]);
});

test('it fails closed on any other request and logs each request', async () => {
  const ctx = await setupTest();
  const answer = await ctx.callStub('GET', '/repos/acme/widgets');
  const logs = await run(['docker', 'logs', ctx.name]);

  expect(answer).toBe('500 {"message":"stub-github-token-api answers no other request"}');

  expect(logs).toStrictEqual({
    exitCode: 0,
    stdout: 'listening\nGET /repos/acme/widgets 500\n',
    stderr: '',
  });
});
