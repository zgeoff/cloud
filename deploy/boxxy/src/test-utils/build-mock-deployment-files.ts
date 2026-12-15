// A deployment shaped as hq's is, path to text: one flow that names a recipe on each part the
// server install hosts, with the agent recipe given the tools passed in.
export function buildMockDeploymentFiles(agentTools: readonly string[]): Record<string, string> {
  const deployment = `
import { githubPlugin, merge, mergeJob } from '@boxxy/github';
import { defineDeployment, defineFlow, defineItemType, definePool, defineRecipe, defineStep, end, fn, proc } from '@boxxy/kit';
import { jsonlFile, reporterJsonlPlugin } from '@boxxy/reporter-jsonl';
import { agentSession, workerAgentSdkPlugin } from '@boxxy/worker-agent-sdk';
import { noslopPlugin, noslopReview, review } from '@zgeoff/boxxy-noslop';
import { changedPaths, changedPathsStep, pathsPlugin } from '@zgeoff/boxxy-paths';
import { z } from 'zod';

const toJsonl = { via: jsonlFile, settings: {} };
const input = z.object({ repo: z.string() });
const build = defineStep({ name: 'build', input, outcomes: { built: z.object({ head: z.string() }) } });

const flow = defineFlow({
  name: 'chore',
  input,
  steps: { build, review, changedPaths: changedPathsStep, merge },
  recipes: {
    build: defineRecipe(build, {
      name: 'build-v1',
      worker: agentSession,
      settings: {
        agent: 'boxxy',
        model: 'claude-opus-5-5',
        effort: 'medium',
        prompt: 'prompts/build.md',
        tools: ${JSON.stringify(agentTools)},
        skills: [],
      },
      attempts: 1,
      timeoutMinutes: 60,
    }),
    review: defineRecipe(review, { name: 'review-v1', worker: proc(noslopReview), settings: {}, attempts: 1, timeoutMinutes: 45 }),
    changedPaths: defineRecipe(changedPathsStep, { name: 'paths-v1', worker: fn(changedPaths), settings: {}, attempts: 1, timeoutMinutes: 5 }),
    merge: defineRecipe(merge, { name: 'merge-v1', worker: fn(mergeJob), settings: { method: 'squash' }, attempts: 1, timeoutMinutes: 30 }),
  },
  reporters: {},
  facts: { 'item.held': [toJsonl] },
  async run() {
    return end('done');
  },
});

export default defineDeployment({
  name: 'mock',
  plugins: [githubPlugin, noslopPlugin, pathsPlugin, workerAgentSdkPlugin, reporterJsonlPlugin],
  itemTypes: [defineItemType({ name: 'chore', schema: input, flow })],
  limits: [],
  pools: [build, review, changedPathsStep, merge].map((step) =>
    definePool({ name: step.name, takes: { step }, order: (run) => [run.wantedAt] }),
  ),
  settings: { 'worker-agent-sdk': { skills: { source: 'acme/skills', ref: '${'0'.repeat(40)}' } } },
});
`;

  return { 'deployment.ts': deployment, 'prompts/build.md': 'Build {{ title }}.\n' };
}
