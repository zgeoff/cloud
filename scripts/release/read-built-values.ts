import type { PinValues } from './collect-pin-values.ts';
import type { ReleaseValues } from './plan-pin-edits.ts';
import type { BuiltImage, ReleaseRecord } from './release-registry.ts';
import { toRunOptions } from './to-run-options.ts';
import type { BumpContext } from './types.ts';

export interface Skip {
  readonly skip: string;
}

export interface ReadValues {
  readonly version: string;
  readonly values: ReleaseValues;
  readonly source?: { readonly text: string; readonly url: string };
}

export interface BuiltInput {
  readonly record: ReleaseRecord;
  readonly built: readonly BuiltImage[];
  readonly held: PinValues;
}

// A push run stores a new image of each kind, so the inputs decide whether a pin moves: an image
// whose inputs match the commit its pin names keeps that pin, and a pin that names a commit the run
// does not descend from stays too, so a rerun of an older run moves nothing back.
export async function readBuiltValues(
  context: BumpContext,
  input: BuiltInput,
): Promise<ReadValues | Skip | Error> {
  const sha = context.env['GITHUB_SHA'] ?? '';

  if (!/^[0-9a-f]{40}$/u.test(sha)) {
    return new Error(`GITHUB_SHA must be a full commit hash: ${sha}`);
  }

  const tags: Record<string, string> = {};
  const digests: Record<string, string> = {};
  let moved = 0;

  for (const image of input.built) {
    const groups = findImageGroups(input.record, image.image);
    const held = input.held[groups.pin];

    const change = await readInputChange(context, image, held?.[groups.tag] ?? '', sha);

    if (change instanceof Error) {
      return change;
    }

    tags[image.image] = held?.[groups.tag] ?? '';
    digests[image.image] = held?.[groups.digest] ?? '';

    if (change === 'changed') {
      const stored = readStoredReference(context.env[image.reference] ?? '', image.image);

      if (stored instanceof Error) {
        return stored;
      }

      tags[image.image] = stored.tag;
      digests[image.image] = stored.digest;
      moved += 1;
    }
  }

  const short = sha.slice(0, 12);

  return moved === 0
    ? { skip: `no image of ${short} has new inputs, so no pin moves` }
    : {
        version: short,
        values: { tags, digests },
        source: { text: short, url: `https://github.com/${input.record.repo}/commit/${sha}` },
      };
}

function findImageGroups(record: ReleaseRecord, image: string) {
  for (const pin of record.pins) {
    const parts = pin.lines.flatMap((line) => Object.entries(line.parts));
    const tag = parts.find(([, part]) => part.kind === 'image-tag' && part.image === image)?.[0];
    const digest = parts.find(([, part]) => part.kind === 'digest' && part.image === image)?.[0];

    if (tag !== undefined && digest !== undefined) {
      return { pin: pin.id, tag, digest };
    }
  }

  return { pin: '', tag: '', digest: '' };
}

type InputChange = 'changed' | 'unchanged';

// a pin whose commit the checkout cannot name leaves no way to tell what changed since, so it moves
async function readInputChange(
  context: BumpContext,
  image: BuiltImage,
  heldTag: string,
  sha: string,
): Promise<InputChange | Error> {
  const pinned = /(?:^|-)(?<commit>[0-9a-f]{12,40})$/u.exec(heldTag)?.groups?.['commit'];
  const options = toRunOptions(context);

  const known =
    pinned === undefined
      ? undefined
      : await context.run(['git', 'cat-file', '-e', `${pinned}^{commit}`], options);

  if (pinned === undefined || known?.exitCode !== 0) {
    return 'changed';
  }

  const ancestor = await context.run(['git', 'merge-base', '--is-ancestor', pinned, sha], options);

  if (ancestor.exitCode === 1) {
    return 'unchanged';
  }

  if (ancestor.exitCode !== 0) {
    return new Error(`cannot compare ${pinned} with ${sha}: ${ancestor.stderr.toString().trim()}`);
  }

  // no image installs nixie's Pulumi kit, whose lines a nixie bump changes in bun.lock
  const diff = await context.run(
    [
      'git',
      'diff',
      '--quiet',
      '-I',
      '^ +"@heynixie/pulumi-k8s"',
      pinned,
      sha,
      '--',
      ...image.inputs,
    ],
    options,
  );

  if (diff.exitCode > 1) {
    return new Error(`cannot diff ${pinned} and ${sha}: ${diff.stderr.toString().trim()}`);
  }

  return diff.exitCode === 0 ? 'unchanged' : 'changed';
}

function readStoredReference(reference: string, image: string) {
  const match = new RegExp(
    String.raw`^ghcr\.io/zgeoff/${image}:(?<tag>[\w.-]+)@(?<digest>sha256:[0-9a-f]{64})$`,
    'u',
  ).exec(reference);

  return match?.groups === undefined
    ? new Error(`the run stored no ${image} reference: '${reference}'`)
    : { tag: match.groups['tag'] ?? '', digest: match.groups['digest'] ?? '' };
}
