import type { FromLine } from './parse-from-line.ts';
import { parseFromLine } from './parse-from-line.ts';

// the first FROM instruction, the stage that a single-stage Dockerfile builds on
export function findDockerfileBase(dockerfile: string): FromLine | null {
  for (const line of dockerfile.split('\n')) {
    const from = parseFromLine(line);

    if (from !== null) {
      return from;
    }
  }

  return null;
}
