// Masks what restic prints that changes from run to run: IDs, wall-clock times (a seeded 2020 time
// keeps its value), sizes, durations and temp folders.
export function normalizeResticOutput(output: string): string {
  return output
    .split('\n')
    .map((line) =>
      line
        .replace(/^[0-9a-f]{8}  /u, 'ID  ')
        .replace(/snapshot [0-9a-f]{8} /u, 'snapshot ID ')
        .replace(/^created restic repository [0-9a-f]+ at /u, 'created restic repository ID at ')
        .replaceAll(
          /20(?:2[1-9]|[3-9][0-9])-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?/gu,
          'NOW',
        )
        .replaceAll(/(?<seeded>2020-[0-9]{2}-[0-9]{2} [0-9:]{8})\.0+ /gu, '$<seeded> ')
        .replaceAll(/[0-9]+(?:\.[0-9]+)? (?:B|KiB|MiB)/gu, 'SIZE')
        .replace(/ in [0-9]+:[0-9]{2}/u, ' in T')
        .replace(/^\[[0-9]+:[0-9]{2}\] /u, '[T] ')
        .replace(/\/tmp\/tmp\.[A-Za-z0-9]+/u, '/tmp/tmp.X'),
    )
    .join('\n');
}
