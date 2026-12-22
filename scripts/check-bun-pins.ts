import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadAgentImagePins } from './load-agent-image-pins.ts';
import type { Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';

export interface CheckBunPinsOptions {
  readonly root: string;
  readonly run: Runner;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

export async function checkBunPins(options: Readonly<CheckBunPinsOptions>): Promise<number> {
  const dockerfile = join(options.root, 'images/agent/Dockerfile');

  const imagePins = await loadAgentImagePins(dockerfile);
  const text = await readFile(dockerfile, 'utf8');

  const held = collectImageBunVersions(imagePins, text);

  const pins = await readRepoPins(options.run);

  if (pins instanceof Error) {
    options.printErr(`${pins.message}\n`);

    return 1;
  }

  const lacking = pins.filter((pin) => !held.includes(pin.version));

  if (lacking.length === 0) {
    options.printOut(`the agent image holds every pinned Bun: ${pins.length} repositories\n`);

    return 0;
  }

  const lines = lacking.map(
    (pin) => `zgeoff/${pin.repo} pins Bun ${pin.version}, which the agent image lacks\n`,
  );

  options.printErr(
    `${lines.join('')}fix: add the version, as the Bun versions section of docs/runbooks/agent-image.md says\n`,
  );

  return 1;
}

// an ARG that the install loop does not name installs nothing, whatever a comment says of it
function collectImageBunVersions(
  imagePins: Readonly<Record<string, string>>,
  dockerfile: string,
): string[] {
  const code = dockerfile.replaceAll(/^\s*#.*\n/gmu, '');
  const loop = /^RUN for pin in (?<list>[^;]*); do/mu.exec(code)?.groups?.['list'] ?? '';

  return Object.entries(imagePins)
    .filter(([name]) => /^BUN(?:_[A-Z]+)*_VERSION$/u.test(name))
    .filter(([name]) => loop.includes(`"$${name} $${name.replace(/_VERSION$/u, '_SHA256')}"`))
    .map(([, version]) => version);
}

interface RepoPin {
  readonly repo: string;
  readonly version: string;
}

// every public repository that is neither archived nor a fork, and that has a .bun-version; a
// workflow's GITHUB_TOKEN reads no private repository but its own
async function readRepoPins(run: Runner): Promise<RepoPin[] | Error> {
  const listed = await run([
    'gh',
    'api',
    '--paginate',
    'users/zgeoff/repos?per_page=100',
    '--jq',
    '.[] | select(.archived or .fork | not) | .name',
  ]);

  if (listed.exitCode !== 0) {
    return new Error(`listing the repositories failed: ${listed.stderr.toString().trim()}`);
  }

  const repos = listed.stdout.toString().split('\n').filter(Boolean);

  const pins = await Promise.all(repos.map((repo) => readRepoPin(run, repo)));

  const failures = pins.filter((pin) => pin instanceof Error);

  if (failures.length > 0) {
    return new Error(failures.map((failure) => failure.message).join('\n'));
  }

  const found = pins.filter((pin): pin is RepoPin => pin !== undefined && !(pin instanceof Error));

  // a listing or a token that reads nothing must not pass as an image that holds every pin
  return found.length === 0 ? new Error('no repository has a .bun-version') : found;
}

async function readRepoPin(run: Runner, repo: string): Promise<RepoPin | Error | undefined> {
  const result = await run([
    'gh',
    'api',
    `repos/zgeoff/${repo}/contents/.bun-version`,
    '-H',
    'Accept: application/vnd.github.raw',
  ]);

  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString().trim();

    return stderr.includes('(HTTP 404)')
      ? undefined
      : new Error(`reading the .bun-version of zgeoff/${repo} failed: ${stderr}`);
  }

  // read as the image's bun shim (images/agent/bin/bun.sh) reads it
  const [line = ''] = result.stdout.toString().split('\n');
  const version = line.replaceAll(/[ \t\r]/gu, '').replace(/^v/u, '');

  // the shim runs the default for an empty pin, so it names no version
  return version === '' ? undefined : { repo, version };
}

if (import.meta.main) {
  process.exitCode = await checkBunPins({
    root: join(import.meta.dir, '..'),
    run: runProcess,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
