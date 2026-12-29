export interface NixieUpdate {
  // the image of the StatefulSet in the cluster, undefined when there is no StatefulSet
  readonly liveImage: string | undefined;
  readonly targetImage: string;

  // stack config "nixie.updateWithoutBackup", empty when unset
  readonly updateWithoutBackup: string;
}

export type NixieUpdateBackup = 'first-install' | 'unchanged' | 'waived' | 'needed';

// The waiver names one release, so it lapses once a later release is pinned.
export function pickNixieUpdateBackup(update: NixieUpdate): NixieUpdateBackup {
  if (update.liveImage === undefined) {
    return 'first-install';
  }

  if (update.liveImage === update.targetImage) {
    return 'unchanged';
  }

  const release = /:(?<release>\d+\.\d+\.\d+)@/u.exec(update.targetImage)?.groups?.['release'];

  return release === update.updateWithoutBackup ? 'waived' : 'needed';
}
