import type { Imp } from '@impz/client';

export interface ImpActivity extends Readonly<Pick<Imp, 'name' | 'state'>> {
  // the last request through impd's wake proxy; impd's lastActiveAt also moves for the guest's
  // own connections and CPU, so a preview's stack would never read idle by it
  readonly lastUsedAt: Date;
}

export function planSlotEvictions(
  imps: readonly ImpActivity[],
  slots: number,
  opening: string,
): string[] {
  const live = imps.filter((imp) => imp.name !== opening && imp.state === 'running');

  const previews = live.toSorted(
    (left, right) => left.lastUsedAt.getTime() - right.lastUsedAt.getTime(),
  );

  return previews.slice(0, Math.max(0, live.length - (slots - 1))).map((imp) => imp.name);
}
