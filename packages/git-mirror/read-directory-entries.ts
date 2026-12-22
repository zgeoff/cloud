import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';

// a folder that isn't there holds nothing, as before the first clone; any other failure is the
// caller's to report
export async function readDirectoryEntries(path: string): Promise<Dirent[]> {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return [];
    }

    throw error;
  }
}
