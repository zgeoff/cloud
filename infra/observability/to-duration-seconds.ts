const unitSeconds = new Map([
  ['s', 1],
  ['m', 60],
  ['h', 3600],
]);

// A rule's duration, such as 5m, in seconds; undefined for any other text.
export function toDurationSeconds(duration: string): number | undefined {
  const parts = /^(?<count>\d+)(?<unit>[smh])$/u.exec(duration)?.groups;
  const unit = unitSeconds.get(parts?.['unit'] ?? '');

  return parts === undefined || unit === undefined ? undefined : Number(parts['count']) * unit;
}
