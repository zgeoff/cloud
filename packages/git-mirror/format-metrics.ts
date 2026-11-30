export interface MetricsSnapshot {
  readonly answers: ReadonlyMap<string, number>;
  readonly directoryBytes: number;
}

export function formatMetrics(snapshot: MetricsSnapshot): string {
  const answers = [...snapshot.answers.entries()]
    .toSorted((left, right) => left[0].localeCompare(right[0]))
    .map(([outcome, count]) => `git_mirror_answers_total{outcome="${outcome}"} ${count}\n`);

  return [
    '# HELP git_mirror_answers_total Answers to clone requests since the service started, by outcome.\n',
    '# TYPE git_mirror_answers_total counter\n',
    ...answers,
    '# HELP git_mirror_directory_bytes The total size of the mirrors directory.\n',
    '# TYPE git_mirror_directory_bytes gauge\n',
    `git_mirror_directory_bytes ${snapshot.directoryBytes}\n`,
  ].join('');
}
