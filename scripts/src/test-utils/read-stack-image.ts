import { readFile } from 'node:fs/promises';
import { z } from 'zod';

// An image that a stack config file pins, such as backupImage under geoff-cloud:nixie.
export async function readStackImage(
  path: string,
  section: string,
  field: string,
): Promise<string> {
  const sectionSchema = z.object({ [field]: z.string() });
  const schema = z.object({ config: z.object({ [section]: sectionSchema }) });

  const text = await readFile(path, 'utf8');

  const stack = schema.parse(Bun.YAML.parse(text));
  const image = stack.config[section]?.[field];

  if (image === undefined) {
    throw new Error(`${path} holds no ${field} under ${section}`);
  }

  return image;
}
