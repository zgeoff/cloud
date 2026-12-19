// A deployment that declares an item source on the pepys feed plug-in's `workflow-failing` event,
// as hq's red-main source does, path to text. Its flow runs its one recipe on the atc plug-in's
// `atc-session` worker.
export function buildMockPepysFeedDeploymentFiles(): Record<string, string> {
  const deployment = `
import { defineDeployment, defineFlow, defineItemType, definePool, defineRecipe, defineSource, defineStep, end } from '@boxxy/kit';
import { atcPlugin, atcSession } from '@zgeoff/boxxy-atc';
import { pepysFeedPlugin, workflowFailing } from '@zgeoff/boxxy-pepys-feed';
import { z } from 'zod';

const input = z.object({ repo: z.string() });
const triage = defineStep({ name: 'triage', input, outcomes: { triaged: z.object({}) } });

const flow = defineFlow({
  name: 'broken-workflow',
  input,
  steps: { triage },
  recipes: {
    triage: defineRecipe(triage, {
      name: 'triage-v1',
      worker: atcSession,
      settings: {
        agent: 'boxxy-read',
        target: 'geoffcloud',
        model: 'claude-opus-5-5',
        effort: 'medium',
        prompt: 'prompts/triage.md',
        tools: ['Read', 'Glob', 'Grep'],
        skills: [],
      },
      attempts: 1,
      timeoutMinutes: 30,
    }),
  },
  reporters: {},
  facts: {},
  async run() {
    return end('done');
  },
});

const brokenWorkflow = defineItemType({ name: 'broken-workflow', schema: input, flow });

const failingWorkflow = defineSource({
  name: 'failing-workflow',
  on: workflowFailing,
  file: ({ payload }) => [
    {
      key: \`\${payload.repository}:\${payload.workflowPath}\`,
      type: 'broken-workflow',
      title: \`\${payload.workflowPath} fails on \${payload.repository}\`,
      fields: { repo: payload.repository },
    },
  ],
});

export default defineDeployment({
  name: 'mock-pepys-feed',
  plugins: [atcPlugin, pepysFeedPlugin],
  itemTypes: [brokenWorkflow],
  sources: [failingWorkflow],
  limits: [],
  pools: [definePool({ name: 'triage', takes: { step: triage }, order: (run) => [run.wantedAt] })],
  settings: { 'boxxy-atc': { skills: { source: 'acme/skills', ref: '${'0'.repeat(40)}' } } },
});
`;

  return { 'deployment.ts': deployment, 'prompts/triage.md': 'Triage {{ title }}.\n' };
}
