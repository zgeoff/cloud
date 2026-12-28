import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// The doctor's container mounts the folder read-only at /kube, and reads the file as /kube/config.
export async function writeNixieDoctorKubeconfig(directory: string, text: string): Promise<void> {
  await writeFile(join(directory, 'config'), text, { mode: 0o600 });
}
