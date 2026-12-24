import { toMissingAsZero } from './to-missing-as-zero.ts';

// The seconds since a timestamp series, counted from the epoch when Prometheus holds none of it,
// so a writer that stopped, or never wrote, ages past any threshold.
export function toAgeSeconds(timestampSeries: string): string {
  return `(time() - ${toMissingAsZero(timestampSeries)})`;
}
