import { appendFile, readFile } from 'node:fs/promises';
import type { RunOptions, RunResult, Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';

export interface PublishImageOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly run: Runner;
  readonly readText: (path: string) => Promise<string>;
  readonly appendText: (path: string, text: string) => Promise<void>;
  readonly printErr: (text: string) => void;
  readonly wait: (delayMs: number) => Promise<void>;
}

interface ImageTarget {
  // the local image that the test of the run kept, which the push sends and nothing builds again
  readonly local: string;
  readonly repository: string;
}

const targets: Readonly<Record<string, ImageTarget>> = {
  agent: { local: 'cloud/agent-image', repository: 'ghcr.io/zgeoff/cloud-agent-image' },
  files: { local: 'cloud/files-image', repository: 'ghcr.io/zgeoff/cloud-files' },
  boxxy: { local: 'cloud/boxxy-image', repository: 'ghcr.io/zgeoff/cloud-boxxy' },
  pepys: { local: 'cloud/pepys-image', repository: 'ghcr.io/zgeoff/cloud-pepys' },
  gateway: { local: 'cloud/atc-gateway-image', repository: 'ghcr.io/zgeoff/atc-gateway' },
  'gateway-backup': {
    local: 'cloud/atc-gateway-backup-image',
    repository: 'ghcr.io/zgeoff/atc-gateway-backup',
  },
};

const requiredNames = [
  'GH_TOKEN',
  'GITHUB_ACTOR',
  'GITHUB_OUTPUT',
  'GITHUB_SHA',
  'GITHUB_STEP_SUMMARY',
] as const;

// Pushes the image that the run's test kept to GHCR, unless its tag is already published: a
// published tag is immutable, so only a registry that confirms the tag missing is a reason to push.
// The step output `image` holds `<repository>:<tag>@sha256:<digest>`, which the pin job pins by pull request.
export async function publishImage(
  options: Readonly<PublishImageOptions>,
  args: readonly string[],
): Promise<number> {
  const target = args.length === 1 ? targets[args[0] ?? ''] : undefined;

  if (target === undefined) {
    options.printErr(`usage: publish-image.ts <${Object.keys(targets).join('|')}>\n`);

    return 2;
  }

  const missing = requiredNames.find((name) => (options.env[name] ?? '') === '');

  if (missing !== undefined) {
    options.printErr(`publish-image: set ${missing}, as the workflow sets it\n`);

    return 2;
  }

  const sha = options.env['GITHUB_SHA'] ?? '';

  if (!/^[0-9a-f]{40}$/u.test(sha)) {
    options.printErr(`GITHUB_SHA must be a full commit hash: ${sha}\n`);

    return 1;
  }

  const tag = await readTag(options, args[0] ?? '', sha);

  if (tag instanceof Error) {
    options.printErr(`${tag.message}\n`);

    return 1;
  }

  return pushImage(options, target, `${target.repository}:${tag}`);
}

async function readTag(
  options: Readonly<PublishImageOptions>,
  kind: string,
  sha: string,
): Promise<string | Error> {
  if (kind === 'gateway' || kind === 'gateway-backup') {
    return readPinnedTag(options, kind);
  }

  if (kind !== 'pepys') {
    return sha;
  }

  const versions = await options.readText('images/pepys/versions.env');

  const release = /^PEPYS_RELEASE=(?<release>.*)$/mu.exec(versions)?.groups?.['release'] ?? '';
  const version = /^v(?<version>\d+\.\d+\.\d+)$/u.exec(release)?.groups?.['version'];

  return version === undefined
    ? new Error(`PEPYS_RELEASE must be v<major>.<minor>.<patch>: ${release}`)
    : `${version}-${sha.slice(0, 12)}`;
}

// the tag that images/atc-gateway/versions.env pins for the image: a release, not the commit
async function readPinnedTag(
  options: Readonly<PublishImageOptions>,
  kind: 'gateway' | 'gateway-backup',
): Promise<string | Error> {
  const name = kind === 'gateway' ? 'GATEWAY_IMAGE_TAG' : 'BACKUP_IMAGE_TAG';

  const versions = await options.readText('images/atc-gateway/versions.env');

  const tag = new RegExp(`^${name}=(?<tag>.*)$`, 'mu').exec(versions)?.groups?.['tag'] ?? '';

  return /^[\w.-]+$/u.test(tag) ? tag : new Error(`${name} must be a tag: ${tag}`);
}

async function pushImage(
  options: Readonly<PublishImageOptions>,
  target: ImageTarget,
  ref: string,
): Promise<number> {
  const env = options.env;

  const login = await runRegistryCall(
    options,
    ['docker', 'login', 'ghcr.io', '-u', env['GITHUB_ACTOR'] ?? '', '--password-stdin'],
    { stdin: Buffer.from(env['GH_TOKEN'] ?? '') },
  );

  if (login.exitCode !== 0) {
    options.printErr(login.stderr.toString());

    return login.exitCode;
  }

  const lookup = await runRegistryCall(
    options,
    ['docker', 'manifest', 'inspect', ref],
    {},
    (result) => result.exitCode === 0 || isMissingManifest(result),
  );

  if (lookup.exitCode === 0) {
    return recordPublished(options, ref);
  }

  if (!isMissingManifest(lookup)) {
    const lookupError = `${lookup.stdout.toString()}${lookup.stderr.toString()}`;

    options.printErr(`cannot tell whether ${ref} exists: ${lookupError.trim()}\n`);

    return 1;
  }

  const tagged = await options.run(['docker', 'tag', target.local, ref]);

  if (tagged.exitCode !== 0) {
    options.printErr(tagged.stderr.toString());

    return tagged.exitCode;
  }

  return recordPush(options, ref);
}

// ghcr.io drops a connection now and then, such as with an EOF on a blob request, so each call to
// the registry gets more tries, a longer wait apart, before the step fails
const registryAttempts = 4;
const registryRetryDelayMs = 5000;

async function runRegistryCall(
  options: Readonly<PublishImageOptions>,
  argv: readonly string[],
  runOptions: Readonly<RunOptions> = {},
  isAnswer: (result: RunResult) => boolean = (result) => result.exitCode === 0,
): Promise<RunResult> {
  let result = await options.run(argv, runOptions);

  for (let attempt = 1; attempt < registryAttempts && !isAnswer(result); attempt += 1) {
    options.printErr(
      `${argv.slice(0, 3).join(' ')} failed, try ${attempt + 1} of ${registryAttempts}: ${result.stderr.toString().trim()}\n`,
    );

    await options.wait(registryRetryDelayMs * attempt);

    result = await options.run(argv, runOptions);
  }

  return result;
}

function isMissingManifest(result: RunResult): boolean {
  return /no such manifest|manifest unknown/iu.test(
    `${result.stdout.toString()}${result.stderr.toString()}`,
  );
}

async function recordPublished(
  options: Readonly<PublishImageOptions>,
  ref: string,
): Promise<number> {
  const inspected = await runRegistryCall(options, [
    'docker',
    'buildx',
    'imagetools',
    'inspect',
    '--format',
    '{{.Manifest.Digest}}',
    ref,
  ]);

  const digest = inspected.stdout.toString().trim();

  if (inspected.exitCode !== 0 || !/^sha256:[0-9a-f]{64}$/u.test(digest)) {
    options.printErr(`cannot read the digest of ${ref}: ${inspected.stderr.toString().trim()}\n`);

    return 1;
  }

  await options.appendText(
    options.env['GITHUB_STEP_SUMMARY'] ?? '',
    `${ref}: already published, not replaced\n`,
  );

  await options.appendText(options.env['GITHUB_OUTPUT'] ?? '', `image=${ref}@${digest}\n`);

  return 0;
}

async function recordPush(options: Readonly<PublishImageOptions>, ref: string): Promise<number> {
  // a push of the same image to the same tag sends only the blobs the registry lacks, so a retry
  // repeats nothing that landed
  const pushed = await runRegistryCall(options, ['docker', 'push', ref]);

  const inspected =
    pushed.exitCode === 0
      ? await options.run(['docker', 'inspect', '--format', '{{index .RepoDigests 0}}', ref])
      : pushed;

  if (inspected.exitCode !== 0) {
    options.printErr(inspected.stderr.toString());

    return inspected.exitCode;
  }

  const digestRef = inspected.stdout.toString().trim();
  const digest = digestRef.slice(digestRef.indexOf('@') + 1);

  await options.appendText(options.env['GITHUB_STEP_SUMMARY'] ?? '', `${ref}: ${digestRef}\n`);
  await options.appendText(options.env['GITHUB_OUTPUT'] ?? '', `image=${ref}@${digest}\n`);

  return 0;
}

if (import.meta.main) {
  process.exitCode = await publishImage(
    {
      env: process.env,
      run: runProcess,
      readText: (path) => readFile(path, 'utf8'),
      appendText: (path, text) => appendFile(path, text),
      printErr: (text) => {
        process.stderr.write(text);
      },
      wait: (delayMs) => Bun.sleep(delayMs),
    },
    process.argv.slice(2),
  );
}
