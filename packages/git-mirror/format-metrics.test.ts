import { expect, test } from 'bun:test';
import { formatMetrics } from './format-metrics.ts';

test('#formatMetrics renders each outcome count and the directory size in the textfile format', () => {
  expect(
    formatMetrics({
      answers: new Map([
        ['ok', 3],
        ['no_mirror', 1],
      ]),
      directoryBytes: 4096,
    }),
  ).toBe(
    [
      '# HELP git_mirror_answers_total Answers to clone requests since the service started, by outcome.',
      '# TYPE git_mirror_answers_total counter',
      'git_mirror_answers_total{outcome="no_mirror"} 1',
      'git_mirror_answers_total{outcome="ok"} 3',
      '# HELP git_mirror_directory_bytes The total size of the mirrors directory.',
      '# TYPE git_mirror_directory_bytes gauge',
      'git_mirror_directory_bytes 4096',
      '',
    ].join('\n'),
  );
});
