// A deployment that runs its one recipe on the atc plug-in's `atc-session` worker, as hq's agent
// recipes do, and binds a fact to its `atc-message` reporter, path to text.
export function buildMockAtcDeploymentFiles(): Record<string, string> {
  const deployment = `
import { defineDeployment, defineFlow, defineItemType, definePool, defineRecipe, defineStep, end } from '@boxxy/kit';
import { atcMessage, atcPlugin, atcSession } from '@zgeoff/boxxy-atc';
import { z } from 'zod';

const input = z.object({ repo: z.string() });
const triage = defineStep({ name: 'triage', input, outcomes: { triaged: z.object({}) } });

const flow = defineFlow({
  name: 'idea',
  input,
  steps: { triage },
  recipes: {
    triage: defineRecipe(triage, {
      name: 'triage-v2',
      worker: atcSession,
      settings: {
        agent: 'boxxy-read',
        target: 'geoffcloud',
        model: 'claude-opus-5-5',
        effort: 'medium',
        prompt: 'prompts/triage.md',
        tools: ['Read', 'Glob', 'Grep'],
        skills: ['how'],
      },
      attempts: 1,
      timeoutMinutes: 30,
    }),
  },
  reporters: {},
  facts: { 'item.held': [{ via: atcMessage, settings: { session: 'geoffcloud.1.lead' } }] },
  async run() {
    return end('done');
  },
});

export default defineDeployment({
  name: 'mock-atc',
  plugins: [atcPlugin],
  itemTypes: [defineItemType({ name: 'idea', schema: input, flow })],
  limits: [],
  pools: [definePool({ name: 'triage', takes: { step: triage }, order: (run) => [run.wantedAt] })],
  settings: { 'boxxy-atc': { skills: { source: 'acme/skills', ref: '${'0'.repeat(40)}' } } },
});
`;

  return { 'deployment.ts': deployment, 'prompts/triage.md': 'Triage {{ title }}.\n' };
}
