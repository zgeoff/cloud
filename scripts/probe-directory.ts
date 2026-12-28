import { stat } from 'node:fs/promises';

// whether a directory is at the path, as bash's -d tests it
export async function probeDirectory(path: string): Promise<boolean> {
  try {
    const stats = await stat(path);

    return stats.isDirectory();
  } catch {
    return false;
  }
}
