// The series, or 0 when Prometheus holds none of it, so a threshold below 1 fires on a dead
// exporter as well as on a failing one. absent() keeps the selector's equality labels.
export function toMissingAsZero(series: string): string {
  return `(${series} or 0 * absent(${series}))`;
}
