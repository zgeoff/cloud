// The repos boxxy manages, as hq's deployment lists them in managedRepos
// (zgeoff/hq deployment/src/policy/constants.ts). An agent alert files a boxxy item in its repo, so
// a rule whose fix lands elsewhere is labelled owner. Change this list with hq's.
export const boxxyManagedRepos: readonly string[] = [
  'zgeoff/atc',
  'zgeoff/auto-mode',
  'zgeoff/boxxy',
  'zgeoff/cloud',
  'zgeoff/dotfiles',
  'zgeoff/hq',
  'zgeoff/impz',
  'zgeoff/mindbutter',
  'zgeoff/nixie',
  'zgeoff/noslop',
  'zgeoff/pepys',
  'zgeoff/skills',
  'zgeoff/stu',
  'zgeoff/tools',
  'zgeoff/vers',
];
