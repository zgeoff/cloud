import { expandAssetName } from './expand-asset-name.ts';
import { findAssetSum } from './find-asset-sum.ts';
import type { PinMatch } from './find-pin-match.ts';
import { findPinMatch } from './find-pin-match.ts';
import { getOldestVersion } from './get-oldest-version.ts';
import { isNewerVersion } from './is-newer-version.ts';
import { parseReleaseVersion } from './parse-release-version.ts';
import type { Pin, PinPart, ReleaseRecord } from './release-registry.ts';

export interface ReleaseValues {
  readonly sha256sums?: string;

  // each asset's sha256, for a release that ships no SHA256SUMS
  readonly assetSums?: Readonly<Record<string, string>>;
  readonly digests?: Readonly<Record<string, string>>;
  readonly commit?: string;
  readonly tarballSum?: string;

  readonly tags?: Readonly<Record<string, string>>;
}

export interface PinEditsInput {
  readonly record: ReleaseRecord;
  readonly version: string;
  readonly values: ReleaseValues;

  readonly files: Readonly<Record<string, string>>;
}

export interface PinPlan {
  readonly files: Readonly<Record<string, string>>;

  readonly notes: readonly string[];

  readonly written: readonly Pin[];
}

interface LineEdit {
  readonly file: string;
  readonly index: number;
  readonly text: string;
}

interface PinStep {
  readonly pin: Pin;
  readonly note: string;
  readonly edits: readonly LineEdit[];
}

export function planPinEdits(input: PinEditsInput): PinPlan | Error {
  // a record whose pins carry no version or tag, such as built images, has no release version
  const usesVersion = input.record.pins.some((pin) =>
    pin.lines.some((line) =>
      Object.values(line.parts).some((part) => part.kind === 'version' || part.kind === 'tag'),
    ),
  );

  if (usesVersion && parseReleaseVersion(input.version) === undefined) {
    return new Error(`not a release version: '${input.version}'`);
  }

  const steps: PinStep[] = [];

  for (const pin of input.record.pins) {
    const step = planPin(pin, input);

    if (step instanceof Error) {
      return step;
    }

    steps.push(step);
  }

  return {
    files: mergeLineEdits(
      input.files,
      steps.flatMap((step) => step.edits),
    ),
    notes: steps.map((step) => step.note),
    written: steps.filter((step) => step.edits.length > 0).map((step) => step.pin),
  };
}

function planPin(pin: Pin, input: PinEditsInput): PinStep | Error {
  const matches = collectMatches(pin, input.files);
  const wanted = collectWantedParts(pin, input);

  if (matches instanceof Error) {
    return matches;
  }

  if (wanted instanceof Error) {
    return wanted;
  }

  const held = collectHeldParts(pin, matches);

  if (held instanceof Error) {
    return held;
  }

  return planPinStep({ pin, matches, wanted, held, version: input.version });
}

function collectMatches(pin: Pin, files: Readonly<Record<string, string>>) {
  const matches: PinMatch[] = [];

  for (const line of pin.lines) {
    const match = findPinMatch(files, line);

    if (match instanceof Error) {
      return match;
    }

    matches.push(match);
  }

  return matches;
}

function collectWantedParts(pin: Pin, input: PinEditsInput) {
  const wanted: Record<string, string> = {};

  for (const part of pin.lines.flatMap((line) => Object.values(line.parts))) {
    const value = resolvePart(part.kind, part, input);

    if (value instanceof Error) {
      return value;
    }

    wanted[toPartKey(part)] = value;
  }

  return wanted;
}

type PartByKind = { readonly [Kind in PinPart['kind']]: Extract<PinPart, { kind: Kind }> };

type PartResolvers = {
  readonly [Kind in keyof PartByKind]: (
    part: PartByKind[Kind],
    input: PinEditsInput,
  ) => string | Error;
};

// the release workflows run without node_modules, so a keyed record stands in for ts-pattern's
// match
const partResolvers: PartResolvers = {
  version: (_, input) => input.version,
  tag: (_, input) => input.version,
  commit: (part, input) =>
    input.values.commit?.slice(0, part.length) ?? new Error('the release names no commit'),
  sum: (part, input) => resolveSum(part.asset, input),
  digest: (part, input) =>
    input.values.digests?.[part.image] ?? new Error(`the release lists no ${part.image} digest`),
  'tarball-sum': (_, input) =>
    input.values.tarballSum ?? new Error('the release has no tarball sum'),
  'image-tag': (part, input) =>
    input.values.tags?.[part.image] ?? new Error(`the release names no ${part.image} tag`),
};

// TypeScript pairs each part with its resolver only through a kind that is its own type parameter
function resolvePart<Kind extends keyof PartByKind>(
  kind: Kind,
  part: PartByKind[Kind],
  input: PinEditsInput,
): string | Error {
  // the type check refuses a kind with no resolver, so only a registry built outside it lands here
  const resolver: PartResolvers[Kind] | undefined = partResolvers[kind];

  return resolver === undefined
    ? new Error('the registry names a pin part kind that no resolver reads')
    : resolver(part, input);
}

function resolveSum(asset: Extract<PinPart, { kind: 'sum' }>['asset'], input: PinEditsInput) {
  if (typeof asset === 'string') {
    return findSum(input.values, expandAssetName(asset, input.version));
  }

  const named = findPinMatch(input.files, asset);

  return named instanceof Error ? named : findSum(input.values, named.groups['asset'] ?? '');
}

function findSum(values: ReleaseValues, asset: string) {
  return values.assetSums === undefined
    ? findAssetSum(values.sha256sums ?? '', asset)
    : ((Object.hasOwn(values.assetSums, asset) ? values.assetSums[asset] : undefined) ??
        new Error(`the release lists no sha256 digest for ${asset}`));
}

// a pin may hold the sums of two assets of one release, so a sum named by its asset keys apart
function toPartKey(part: PinPart) {
  if (part.kind === 'digest' || part.kind === 'image-tag') {
    return `${part.kind}:${part.image}`;
  }

  return part.kind === 'sum' && typeof part.asset === 'string'
    ? `${part.kind}:${part.asset}`
    : part.kind;
}

function collectHeldParts(pin: Pin, matches: readonly PinMatch[]) {
  const held: Record<string, string> = {};

  for (const [index, line] of pin.lines.entries()) {
    for (const [group, part] of Object.entries(line.parts)) {
      const value = matches[index]?.groups[group] ?? '';
      const known = held[toPartKey(part)];

      if (
        known !== undefined &&
        known !== value &&
        part.kind === 'version' &&
        pin.repairsMismatch === true
      ) {
        held[toPartKey(part)] = getOldestVersion(known, value);
        continue;
      }

      if (known !== undefined && known !== value && part.kind !== 'tag' && part.kind !== 'commit') {
        return new Error(
          `${pin.id} pins ${known} in one line and ${value} in another: pin both at one release`,
        );
      }

      held[toPartKey(part)] = known ?? value;
    }
  }

  return held;
}

interface PinState {
  readonly pin: Pin;
  readonly matches: readonly PinMatch[];
  readonly wanted: Readonly<Record<string, string>>;
  readonly held: Readonly<Record<string, string>>;
  readonly version: string;
}

function planPinStep(state: PinState): PinStep | Error {
  if (state.held['version'] === undefined) {
    return planTagStep(state);
  }

  const pinned = state.held['version'];

  if (pinned === state.version) {
    return (
      findOtherValue(state) ?? {
        pin: state.pin,
        note: `${state.pin.id} already pins ${state.version}`,
        edits: [],
      }
    );
  }

  // a release job that finishes after a newer release's job must not move the pin back
  if (isPinnedNewer(pinned, state.version)) {
    return {
      pin: state.pin,
      note: `${state.pin.id} pins ${pinned}, which is newer than ${state.version}`,
      edits: [],
    };
  }

  return {
    pin: state.pin,
    note: `pinned ${state.pin.id} ${state.version}`,
    edits: planLineEdits(state),
  };
}

function planTagStep(state: PinState): PinStep {
  const keys = Object.keys(state.wanted);
  const to = keys.map((key) => state.wanted[key] ?? '').join(' ');

  // a pin with no version, such as an image tag with its own revision, has no order to keep
  return keys.every((key) => state.held[key] === state.wanted[key])
    ? { pin: state.pin, note: `${state.pin.id} already pins ${to}`, edits: [] }
    : { pin: state.pin, note: `pinned ${state.pin.id} ${to}`, edits: planLineEdits(state) };
}

type Span = PinMatch['spans'][string];

function planLineEdits(state: PinState): LineEdit[] {
  return state.pin.lines.flatMap((line, index) => {
    const match = state.matches[index];

    if (match === undefined) {
      return [];
    }

    // replace the groups from the last to the first, so each span stays where it was
    const spans = Object.entries(match.spans).toSorted(
      (left: readonly [string, Span], right: readonly [string, Span]) => right[1][0] - left[1][0],
    );

    let text = match.text;

    for (const [group, [start, end]] of spans) {
      const part = line.parts[group];
      const value = part === undefined ? undefined : state.wanted[toPartKey(part)];

      text = value === undefined ? text : `${text.slice(0, start)}${value}${text.slice(end)}`;
    }

    return [{ file: line.file, index: match.index, text }];
  });
}

function findOtherValue(state: PinState) {
  const key = state.pin.lines
    .flatMap((line) => Object.values(line.parts))
    .filter((part) => part.kind === 'sum' || part.kind === 'digest' || part.kind === 'tarball-sum')
    .map((part) => toPartKey(part))
    .find((each) => state.held[each] !== state.wanted[each]);

  return key === undefined
    ? undefined
    : new Error(
        `${state.pin.id} pins ${state.version} with ${state.held[key] ?? ''}, but the release lists ${state.wanted[key] ?? ''}`,
      );
}

function isPinnedNewer(pinned: string, version: string) {
  const held = parseReleaseVersion(pinned);
  const target = parseReleaseVersion(version);

  return held !== undefined && target !== undefined && isNewerVersion(held, target);
}

function mergeLineEdits(files: Readonly<Record<string, string>>, edits: readonly LineEdit[]) {
  const lines: Record<string, string[]> = {};

  for (const edit of edits) {
    const fileLines = lines[edit.file] ?? (files[edit.file] ?? '').split('\n');

    fileLines[edit.index] = edit.text;
    lines[edit.file] = fileLines;
  }

  return Object.fromEntries(
    Object.keys(lines).map((file) => [file, lines[file]?.join('\n') ?? '']),
  );
}
