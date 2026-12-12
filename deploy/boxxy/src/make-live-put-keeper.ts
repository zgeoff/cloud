import { rename } from 'node:fs/promises';
import type { Answer, Call, Middleware } from '@boxxy/server';

// The server keeps its live version in memory only, so the install keeps the input of the last
// passing put on the volume, and puts it again at each start.
export function makeLivePutKeeper(file: string): Middleware {
  return async (call: Call, next: () => Promise<Answer>): Promise<Answer> => {
    const answer = await next();

    if (call.name === 'versions.put' && answer.kind === 'ok') {
      await writeLivePut(file, call.input);
    }

    return answer;
  };
}

// a rename, so a stop part way through a write never leaves half a put to replay
async function writeLivePut(file: string, input: unknown): Promise<void> {
  const partial = `${file}.partial`;

  await Bun.write(partial, JSON.stringify(input));

  await rename(partial, file);
}
