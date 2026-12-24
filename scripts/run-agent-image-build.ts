import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ExitError } from './exit-error.ts';
import { findJSONField } from './find-json-field.ts';
import { findRecord } from './find-record.ts';
import { buildImpArgv, formatImpCommand, loadImpJSON } from './imp-cli.ts';
import type { ScriptIO } from './run-or-exit.ts';
import { runOrExit } from './run-or-exit.ts';

export interface AgentImageBuild {
  readonly image: string;
  readonly sha: string;

  readonly cwd: string;

  // a directory the caller owns and removes
  readonly work: string;

  readonly timeout: string;
  readonly timeoutMs: number;
}

export interface BuiltAgentImage {
  readonly source: string;
  readonly digest: string;
}

export async function runAgentImageBuild(
  io: Readonly<ScriptIO>,
  build: Readonly<AgentImageBuild>,
): Promise<BuiltAgentImage> {
  const source = await createImageSource(io, build);

  await runImpBuild(io, build, source);

  const images = await loadImpJSON(io, ['images', 'list']);

  const digest = findJSONField(findRecord(images, 'name', build.image), 'digest');

  return { source, digest: typeof digest === 'string' ? digest : '' };
}

async function createImageSource(io: Readonly<ScriptIO>, build: Readonly<AgentImageBuild>) {
  const source = join(build.work, 'src');
  const tarball = join(build.work, 'src.tar');

  // a git archive keeps the clone's working tree out of the image
  const archive = [
    'git',
    'archive',
    '--output',
    tarball,
    build.sha,
    'images/agent',
    'scripts',
    '.bun-version',
  ];

  await mkdir(source);
  await runOrExit(io, archive, { cwd: build.cwd });
  await runOrExit(io, ['tar', '-xf', tarball, '-C', source]);

  return source;
}

// EX_TEMPFAIL of sysexits.h: a build that only ran out of time, as on a busy host, says nothing of
// the commit, so the host's timer builds the commit again on this code
const TIMED_OUT_EXIT_CODE = 75;

async function runImpBuild(
  io: Readonly<ScriptIO>,
  build: Readonly<AgentImageBuild>,
  source: string,
) {
  const command = formatImpCommand(['images', 'build']);

  io.printErr(
    `building ${build.image} from ${build.sha}; ${command} shows no progress off a terminal\n`,
  );

  const argv = buildImpArgv([
    'images',
    'build',
    join(source, 'images/agent'),
    '--name',
    build.image,
  ]);

  const result = await io.run(argv, { timeoutMs: build.timeoutMs });

  const output = `${result.stdout.toString()}${result.stderr.toString()}`;

  if (output !== '') {
    io.printErr(output);
  }

  if (result.timedOut) {
    throw new ExitError(
      TIMED_OUT_EXIT_CODE,
      `${command} did not finish within ${build.timeout}; impd may still finish ${build.image}, so read ${formatImpCommand(['images', 'list'])} before a retry`,
    );
  }

  if (result.exitCode !== 0) {
    throw new ExitError(1, `${command} failed for ${build.image}`);
  }
}
