// The events a counter series of Alloy's counted over the window, per series. increase() sees no
// rise in a series Alloy makes at its first event, or restores at the same value after a restart,
// so a series new in the window, or from an Alloy started in it, counts whole.
export function toEventCount(series: string, window: string): string {
  const restarted = `changes(process_start_time_seconds[${window}]) > 0`;

  return `((${series} unless ${series} offset ${window}) or (${series} and on (instance) ${restarted}) or increase(${series}[${window}]))`;
}
