// a pin names a release asset whose file name holds the release's version as `{version}`
export function expandAssetName(asset: string, version: string): string {
  return asset.replaceAll('{version}', version);
}
