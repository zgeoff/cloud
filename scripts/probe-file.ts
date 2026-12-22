import { stat } from 'node:fs/promises';

// whether a regular file is at the path, as bash's -f tests it
export async function probeFile(path: string): Promise<boolean> {
  try {
    const stats = await stat(path);

    return stats.isFile();
  } catch {
    return false;
  }
}
