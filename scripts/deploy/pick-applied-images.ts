import type { ImageRefs } from './types.ts';

export interface AppliedImagesInput {
  readonly deployedCommit: string;

  // the newest record of an apply, with the commit it applied and the images it shipped
  readonly record: { readonly commit: string; readonly images: ImageRefs } | undefined;

  // the images that the stack config pins at the deployed commit
  readonly pinnedImages: ImageRefs;
}

// Picks the images that the prod stack holds now: the newest apply's own, while the deployed/prod
// tag still names that apply's commit, and the stack config's pins otherwise, as for a stack that a
// person applied by hand or that no apply has recorded.
export function pickAppliedImages(input: Readonly<AppliedImagesInput>): ImageRefs {
  return input.record?.commit === input.deployedCommit ? input.record.images : input.pinnedImages;
}
