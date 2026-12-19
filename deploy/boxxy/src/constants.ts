// The agent entry that every agent recipe of hq's deployment names, the most tools any of its
// recipes gives, and the steps its recipes run. A put whose recipe goes past these fails.
export const agentName = 'boxxy';

export const agentTools = [
  'Read',
  'Glob',
  'Grep',
  'Bash',
  'Skill',
  'Agent',
  'Edit',
  'Write',
  'WebFetch',
  'WebSearch',
] as const;

export const agentSteps = ['triage', 'design', 'build'] as const;

// the plug-ins whose declaration entry hq's deployment imports; the bundler answers each import
// with the installed copy
export const deploymentPlugins = [
  '@boxxy/github',
  '@boxxy/reporter-jsonl',
  '@boxxy/worker-agent-sdk',
  '@zgeoff/boxxy-atc',
  '@zgeoff/boxxy-noslop',
  '@zgeoff/boxxy-paths',
  '@zgeoff/boxxy-pepys-feed',
] as const;
