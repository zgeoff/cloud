// The images that the stack config pins by tag and digest, and that a deploy ships as the run built
// them. The environment variable of each one holds its reference, as the push run's store job
// outputs it.
export const stackImages = [
  {
    name: 'files',
    stackKey: 'geoff-cloud:files',
    env: 'FILES_IMAGE',
    repository: 'ghcr.io/zgeoff/cloud-files',
  },
  {
    name: 'pepys',
    stackKey: 'geoff-cloud:pepys',
    env: 'PEPYS_IMAGE',
    repository: 'ghcr.io/zgeoff/cloud-pepys',
  },
  {
    name: 'boxxy',
    stackKey: 'geoff-cloud:boxxy',
    env: 'BOXXY_IMAGE',
    repository: 'ghcr.io/zgeoff/cloud-boxxy',
  },
] as const;

// the deployment environment whose newest record holds the images the last apply shipped
export const appliedImagesEnvironment = 'prod-images';
