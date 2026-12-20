import { appendFile, readFile } from 'node:fs/promises';
import type { Clock } from '@zgeoff/std';
import { systemClock } from '@zgeoff/std';
import type { RunResult, Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';

export interface PublishImageOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly run: Runner;
  readonly readText: (path: string) => Promise<string>;
  readonly appendText: (path: string, text: string) => Promise<void>;
  readonly printErr: (text: string) => void;
  readonly clock: Clock;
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

// every try of every registry call of one image ends within this, the limit that one try of a
// subprocess had before the retries, so a hung push leaves the store-images job, whose 20 minutes
// cover every image, the time to report it
const publishBudgetMs = 600_000;

async function pushImage(
  options: Readonly<PublishImageOptions>,
  target: ImageTarget,
  ref: string,
): Promise<number> {
  const env = options.env;
  const deadlineMs = options.clock.now() + publishBudgetMs;

  const login = await runRegistryCall(options, deadlineMs, {
    argv: ['docker', 'login', 'ghcr.io', '-u', env['GITHUB_ACTOR'] ?? '', '--password-stdin'],
    stdin: Buffer.from(env['GH_TOKEN'] ?? ''),
  });

  if (login.exitCode !== 0) {
    options.printErr(login.stderr.toString());

    return login.exitCode;
  }

  const lookup = await runRegistryCall(options, deadlineMs, {
    argv: ['docker', 'manifest', 'inspect', ref],
    isAnswer: (result) => result.exitCode === 0 || isMissingManifest(result),
  });

  if (lookup.exitCode === 0) {
    return recordPublished(options, deadlineMs, ref);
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

  return recordPush(options, deadlineMs, ref);
}

// ghcr.io drops a connection now and then, such as with an EOF on a blob request, so each call to
// the registry gets more tries, a longer wait apart, before the step fails
const registryAttempts = 4;
const registryRetryDelayMs = 5000;

interface RegistryCall {
  readonly argv: readonly string[];
  readonly stdin?: Buffer;

  // a result that ends the tries; without it, only a zero exit does
  readonly isAnswer?: (result: RunResult) => boolean;
}

async function runRegistryCall(
  options: Readonly<PublishImageOptions>,
  deadlineMs: number,
  call: RegistryCall,
): Promise<RunResult> {
  const command = call.argv.slice(0, 3).join(' ');
  const isAnswer = call.isAnswer ?? ((result: RunResult) => result.exitCode === 0);

  const runBeforeDeadline = () =>
    options.run(call.argv, {
      ...(call.stdin === undefined ? {} : { stdin: call.stdin }),
      timeoutMs: deadlineMs - options.clock.now(),
    });

  let result = await runBeforeDeadline();

  for (let attempt = 1; attempt < registryAttempts && !isAnswer(result); attempt += 1) {
    const delayMs = registryRetryDelayMs * attempt;

    if (options.clock.now() + delayMs >= deadlineMs) {
      options.printErr(
        `${command} failed (${formatFailure(result)}), and the ${publishBudgetMs / 60_000}-minute publish budget leaves no time for another try\n`,
      );

      return result;
    }

    options.printErr(
      `${command} failed (${formatFailure(result)}); try ${attempt + 1} of ${registryAttempts} in ${delayMs / 1000} s\n`,
    );

    await options.clock.sleep(delayMs);

    result = await runBeforeDeadline();
  }

  return result;
}

function formatFailure(result: RunResult): string {
  return result.timedOut
    ? 'it ran until the publish budget ran out'
    : result.stderr.toString().trim();
}

function isMissingManifest(result: RunResult): boolean {
  return /no such manifest|manifest unknown/iu.test(
    `${result.stdout.toString()}${result.stderr.toString()}`,
  );
}

async function recordPublished(
  options: Readonly<PublishImageOptions>,
  deadlineMs: number,
  ref: string,
): Promise<number> {
  const inspected = await runRegistryCall(options, deadlineMs, {
    argv: ['docker', 'buildx', 'imagetools', 'inspect', '--format', '{{.Manifest.Digest}}', ref],
  });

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

async function recordPush(
  options: Readonly<PublishImageOptions>,
  deadlineMs: number,
  ref: string,
): Promise<number> {
  // a push of the same image to the same tag sends only the blobs the registry lacks, so a retry
  // repeats nothing that landed
  const pushed = await runRegistryCall(options, deadlineMs, { argv: ['docker', 'push', ref] });

  const inspected =
    pushed.exitCode === 0
      ? await options.run(['docker', 'inspect', '--format', '{{index .RepoDigests 0}}', ref])
      : pushed;

  if (inspected.exitCode !== 0) {
    // a push stopped at the budget wrote nothing, and its retry line already said why
    const failure = inspected.stderr.toString();

    if (failure !== '') {
      options.printErr(failure);
    }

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
      clock: systemClock,
    },
    process.argv.slice(2),
  );
}
