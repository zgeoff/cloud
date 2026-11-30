import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { createKeyedLock } from './create-keyed-lock.ts';

export interface MirrorState {
  readonly findLastUsedMs: (path: string) => number | undefined;
  readonly findRepoID: (path: string) => { id: number; checkedAtMs: number } | undefined;
  readonly isSkipped: (path: string, nowMs: number) => boolean;
  readonly writeUse: (path: string, nowMs: number) => Promise<void>;
  readonly writeSkip: (path: string, untilMs: number) => Promise<void>;
  readonly writeRepoID: (path: string, id: number, checkedAtMs: number) => Promise<void>;
  readonly removeMirror: (path: string) => Promise<void>;
}

// The service's own state, outside the mirrors' directory: each mirror's last use, the repos it
// skips and each mirror's GitHub repo ID.
export async function createMirrorState(stateDirectory: string): Promise<MirrorState> {
  const file = join(stateDirectory, 'state.json');

  const state = await readState(file);

  const lock = createKeyedLock();

  const writeNow = (): Promise<void> =>
    lock.run('file', async () => {
      await mkdir(stateDirectory, { recursive: true });
      await writeFile(`${file}.tmp`, JSON.stringify(state));
      await rename(`${file}.tmp`, file);
    });

  return {
    findLastUsedMs: (path) => state.lastUsedMs[path],
    findRepoID: (path) => state.repoIDs[path],
    isSkipped: (path, nowMs) => (state.skippedUntilMs[path] ?? 0) > nowMs,
    writeUse: (path, nowMs) => {
      state.lastUsedMs[path] = nowMs;

      return writeNow();
    },
    writeSkip: (path, untilMs) => {
      state.skippedUntilMs[path] = untilMs;

      return writeNow();
    },
    writeRepoID: (path, id, checkedAtMs) => {
      state.repoIDs[path] = { id, checkedAtMs };

      return writeNow();
    },
    removeMirror: (path) => {
      delete state.lastUsedMs[path];
      delete state.repoIDs[path];

      return writeNow();
    },
  };
}

const repoIDSchema = z.object({ id: z.number(), checkedAtMs: z.number() });

const stateSchema = z.object({
  lastUsedMs: z.record(z.string(), z.number()),
  skippedUntilMs: z.record(z.string(), z.number()),
  repoIDs: z.record(z.string(), repoIDSchema),
});

type State = z.infer<typeof stateSchema>;

async function readState(file: string): Promise<State> {
  const text = await readFile(file, 'utf8').catch(() => null);

  const parsed = text === null ? null : stateSchema.safeParse(parseJSON(text));

  return parsed?.success === true
    ? parsed.data
    : { lastUsedMs: {}, skippedUntilMs: {}, repoIDs: {} };
}

// text that is no JSON, such as a file cut short, reads as no state
function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
