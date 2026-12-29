export const alertFeedCaller = 'service:alert-feed';

// the plug-ins whose declaration entry hq's deployment imports; the bundler answers each import
// with the installed copy
export const deploymentPlugins = [
  '@boxxy/github',
  '@boxxy/reporter-jsonl',
  '@zgeoff/boxxy-alert-feed',
  '@zgeoff/boxxy-atc',
  '@zgeoff/boxxy-noslop',
  '@zgeoff/boxxy-paths',
  '@zgeoff/boxxy-pepys-feed',
] as const;
