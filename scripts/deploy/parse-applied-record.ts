import { z } from 'zod';
import type { ImageRefs } from './types.ts';

const imagesSchema = z.record(z.string(), z.string());
const deploymentSchema = z.object({ sha: z.string(), payload: z.object({ images: imagesSchema }) });
const deploymentsSchema = z.array(deploymentSchema);

// Parses the newest deployment that gh printed, as a record of an apply: the commit it applied and
// the images it shipped. It returns undefined for an empty list and for a deployment that holds no
// images, which a deployment of another kind is.
export function parseAppliedRecord(
  text: string,
): { readonly commit: string; readonly images: ImageRefs } | undefined {
  const listing: unknown = JSON.parse(text);
  const parsed = deploymentsSchema.safeParse(listing);
  const newest = parsed.success ? parsed.data[0] : undefined;

  return newest === undefined ? undefined : { commit: newest.sha, images: newest.payload.images };
}
