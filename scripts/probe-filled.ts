import { stat } from 'node:fs/promises';

// whether something with content is at the path, as bash's -s tests it
export async function probeFilled(path: string): Promise<boolean> {
  try {
    const stats = await stat(path);

    return stats.size > 0;
  } catch {
    return false;
  }
}
