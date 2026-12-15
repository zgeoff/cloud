import { rename, writeFile } from 'node:fs/promises';
import { createKeyedLock } from './create-keyed-lock.ts';
import { formatMetrics } from './format-metrics.ts';

export interface Metrics {
  readonly writeAnswer: (outcome: string) => Promise<void>;
  readonly writeDirectoryBytes: (bytes: number) => Promise<void>;
}

// The node exporter's textfile file, which a sibling unit copies to the textfile directory: the
// service itself writes under its state directory alone.
export function createMetrics(file: string): Metrics {
  const answers = new Map<string, number>();

  const lock = createKeyedLock();
  let directoryBytes = 0;

  const writeFileNow = (): Promise<void> =>
    lock.run('file', async () => {
      await writeFile(`${file}.tmp`, formatMetrics({ answers, directoryBytes }), { mode: 0o644 });
      await rename(`${file}.tmp`, file);
    });

  return {
    writeAnswer: (outcome) => {
      answers.set(outcome, (answers.get(outcome) ?? 0) + 1);

      return writeFileNow();
    },
    writeDirectoryBytes: (bytes) => {
      directoryBytes = bytes;

      return writeFileNow();
    },
  };
}
