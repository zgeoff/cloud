// A working exporter may have lost just one timer's file. Preserve the host on its zero.
export function toHostAgeSeconds(metric: string): string {
  const exporters = 'up{job="node-exporter"}';
  const missing = `max by (host) ((${exporters} == 1) unless on (host) ${metric})`;

  return `(time() - (${metric} or 0 * ${missing} or (0 * absent(${metric}) unless on () ${exporters})))`;
}
