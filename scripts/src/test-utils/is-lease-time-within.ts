// Whether the value is a Lease's MicroTime, in whole seconds, between the seconds that hold the two
// times.
export function isLeaseTimeWithin(value: unknown, startMs: number, endMs: number): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000000Z$/u.test(value)) {
    return false;
  }

  const seconds = Date.parse(value) / 1000;

  return seconds >= Math.floor(startMs / 1000) && seconds <= Math.floor(endMs / 1000);
}
