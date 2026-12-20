import { appendFile, readFile } from 'node:fs/promises';
import type { Clock } from '@zgeoff/std';
import { systemClock } from '@zgeoff/std';
import type { RunOptions, RunResult, Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';

export interface PublishImageOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly run: Runner;
  readonly readText: (path: string) => Promise<string>;
  readonly appendText: (path: string, text: string) => Promise<void>;
  readonly printErr: (text: string) => void;
  readonly clock: Pick<Clock, 'sleep'>;
}

interface ImageTarget {
  // the local image that the test of the run kept, which the push sends and nothing builds again
  readonly local: string;
  readonly repository: string;
}

const targets: Readonly<Record<string, ImageTarget>> = {
  agent: {
    local: 'cloud/agent-image',
    repository: 'ghcr.io/zgeoff/cloud-agent-image',
  },
  files: {
    local: 'cloud/files-image',
    repository: 'ghcr.io/zgeoff/cloud-files',
  },
  boxxy: {
    local: 'cloud/boxxy-image',
    repository: 'ghcr.io/zgeoff/cloud-boxxy',
  },
  pepys: {
    local: 'cloud/pepys-image',
    repository: 'ghcr.io/zgeoff/cloud-pepys',
  },
  gateway: {
    local: 'cloud/atc-gateway-image',
    repository: 'ghcr.io/zgeoff/atc-gateway',
  },
  'gateway-backup': {
    local: 'cloud/atc-gateway-backup-image',
    repository: 'ghcr.io/zgeoff/atc-gateway-backup',
  },
};

const retryDelaysMs = [10_000, 30_000, 60_000] as const;

// a failure of the connection to the registry or of the registry's front end, which a later try
// can get past
const transportErrorPattern =
  /\bEOF\b|connection reset|connection refused|broken pipe|i\/o timeout|TLS handshake timeout|Client\.Timeout|timeout awaiting|no such host|server misbehaving|http2: client connection lost|http2: server sent GOAWAY|HTTP status: 50[234]\b|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout/iu;

// a refusal is the registry's answer, which no later try changes, whatever else the output holds;
// it matches the registry's error codes, so the same word in a URL or a tag is no refusal
const refusalPattern =
  /(?:^|\s)(?:denied|unauthorized|forbidden):|\b40[13] (?:Unauthorized|Forbidden)\b/imu;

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
    ref,
    ['docker', 'login', 'ghcr.io', '-u', env['GITHUB_ACTOR'] ?? '', '--password-stdin'],
    { stdin: Buffer.from(env['GH_TOKEN'] ?? '') },
  );

  if (login.exitCode !== 0) {
    options.printErr(toOutputText(login));

    return login.exitCode;
  }

  // a transport error is no answer: only a registry that answers `manifest unknown` leads to a push
  const lookup = await runRegistryCall(options, ref, ['docker', 'manifest', 'inspect', ref]);

  if (lookup.exitCode === 0) {
    return recordPublished(options, ref);
  }

  const lookupError = toOutputText(lookup);

  // any sign of a transport error, even beside a refusal, makes the answer too unsure to push on
  if (
    !/no such manifest|manifest unknown/iu.test(lookupError) ||
    transportErrorPattern.test(toDiagnosticText(lookupError, ref))
  ) {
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

async function runRegistryCall(
  options: Readonly<PublishImageOptions>,
  ref: string,
  argv: readonly string[],
  runOptions?: Readonly<RunOptions>,
): Promise<RunResult> {
  let result = await options.run(argv, runOptions);

  for (const [index, delayMs] of retryDelaysMs.entries()) {
    const output = toOutputText(result);

    if (result.exitCode === 0 || !isTransportFailure(output, ref)) {
      return result;
    }

    options.printErr(
      `publish-image: ${argv.slice(0, 2).join(' ')} failed on its transport, try ${index + 1} of ${retryDelaysMs.length + 1}; trying again in ${delayMs / 1000} s: ${output.trim()}\n`,
    );

    await options.clock.sleep(delayMs);

    result = await options.run(argv, runOptions);
  }

  return result;
}

// docker writes a registry error to either stream, so a failure reads both
function toOutputText(result: Readonly<RunResult>): string {
  const stdout = result.stdout.toString();

  return stdout === '' || stdout.endsWith('\n')
    ? `${stdout}${result.stderr.toString()}`
    : `${stdout}\n${result.stderr.toString()}`;
}

function isTransportFailure(output: string, ref: string): boolean {
  const diagnostic = toDiagnosticText(output, ref);

  return transportErrorPattern.test(diagnostic) && !refusalPattern.test(diagnostic);
}

// docker echoes the request URL in quotes and the image's tag, either of which can hold a word such
// as EOF that is no error, so the patterns read the output without them
function toDiagnosticText(output: string, ref: string): string {
  const tag = ref.slice(ref.lastIndexOf(':') + 1);

  return output.replaceAll(/"[^"\n]*"/gu, '""').replaceAll(tag, '');
}

async function recordPublished(
  options: Readonly<PublishImageOptions>,
  ref: string,
): Promise<number> {
  const inspected = await runRegistryCall(options, ref, [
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
    options.printErr(`cannot read the digest of ${ref}: ${toOutputText(inspected).trim()}\n`);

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
  // a later try pushes the same local image to the same ref, which the lookup confirmed missing
  const pushed = await runRegistryCall(options, ref, ['docker', 'push', ref]);

  const inspected =
    pushed.exitCode === 0
      ? await options.run(['docker', 'inspect', '--format', '{{index .RepoDigests 0}}', ref])
      : pushed;

  if (inspected.exitCode !== 0) {
    options.printErr(toOutputText(inspected));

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
