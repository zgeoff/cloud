import { collectAssetSums } from './collect-asset-sums.ts';
import { expandAssetName } from './expand-asset-name.ts';
import type { ReleaseRead, ReleaseReadResult } from './read-release-values.ts';
import type { ReleaseRecord } from './release-registry.ts';
import { runChecked } from './run-checked.ts';

export async function readAssetDigestsValues(
  read: ReleaseRead,
): Promise<ReleaseReadResult | Error> {
  const assetSums = await readAssetSums(read);

  return assetSums instanceof Error ? assetSums : { values: { assetSums }, flags: [] };
}

// each asset's sha256, which GitHub lists as the asset's `digest`
export async function readAssetSums(
  read: ReleaseRead,
): Promise<Readonly<Record<string, string>> | Error> {
  const listed = await runChecked(read.run, [
    'gh',
    'api',
    `repos/${read.record.repo}/releases/tags/${read.record.tagPrefix}${read.version}`,
    '--jq',
    '[.assets[] | {name, digest}]',
  ]);

  if (listed instanceof Error) {
    return listed;
  }

  const assets: unknown = JSON.parse(listed);
  const assetSums = collectAssetSums(assets);

  // a missing digest fails here, before the bump touches the checkout
  const missing = findPinnedAssets(read.record, read.version).find(
    (asset) => !Object.hasOwn(assetSums, asset),
  );

  return missing === undefined
    ? assetSums
    : new Error(`the release lists no sha256 digest for ${missing}`);
}

function findPinnedAssets(record: ReleaseRecord, version: string) {
  return record.pins.flatMap((pin) =>
    pin.lines.flatMap((line) =>
      Object.values(line.parts).flatMap((part) =>
        part.kind === 'sum' && typeof part.asset === 'string'
          ? [expandAssetName(part.asset, version)]
          : [],
      ),
    ),
  );
}
