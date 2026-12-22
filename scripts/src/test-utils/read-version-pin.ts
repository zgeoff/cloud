import { readFile } from 'node:fs/promises';

// One pin of a versions.env file, such as RESTIC_IMAGE.
export async function readVersionPin(path: string, name: string): Promise<string> {
  const text = await readFile(path, 'utf8');

  const line = text.split('\n').find((entry) => entry.startsWith(`${name}=`));

  if (line === undefined) {
    throw new Error(`${path} holds no ${name}`);
  }

  return line.slice(name.length + 1);
}
