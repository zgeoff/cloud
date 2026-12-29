// A deployment that declares an item source on the alert feed plug-in's `alert-firing` event, keyed
// as hq's deployment keys each alert episode. Its flow runs its one recipe on the atc plug-in's
// `atc-session` worker.
export function buildMockAlertFeedDeploymentFiles(): Record<string, string> {
  const deployment = `
import { defineDeployment, defineFlow, defineItemType, definePool, defineRecipe, defineSource, defineStep, end } from '@boxxy/kit';
import { alertFeedPlugin, alertFiring, alertKey } from '@zgeoff/boxxy-alert-feed';
import { atcPlugin, atcSession } from '@zgeoff/boxxy-atc';
import { z } from 'zod';

const input = z.object({ repo: z.string() });
const fix = defineStep({ name: 'fix', input, outcomes: { fixed: z.object({}) } });

const flow = defineFlow({
  name: 'bug',
  input,
  steps: { fix },
  recipes: {
    fix: defineRecipe(fix, {
      name: 'fix-v1',
      worker: atcSession,
      settings: {
        agent: 'boxxy-read',
        target: 'geoffcloud',
        model: 'claude-opus-5-5',
        effort: 'medium',
        prompt: 'prompts/fix.md',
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

const bug = defineItemType({ name: 'bug', schema: input, flow });

const alertFiringSource = defineSource({
  name: 'alert-firing',
  on: alertFiring,
  file: ({ payload }) => [
    {
      key: alertKey.build(payload),
      type: 'bug',
      title: \`\${payload.alertname}: \${payload.summary}\`,
      fields: { repo: payload.repo },
    },
  ],
});

export default defineDeployment({
  name: 'mock-alert-feed',
  plugins: [atcPlugin, alertFeedPlugin],
  itemTypes: [bug],
  sources: [alertFiringSource],
  limits: [],
  pools: [definePool({ name: 'fix', takes: { step: fix }, order: (run) => [run.wantedAt] })],
  settings: { 'boxxy-atc': { skills: { source: 'acme/skills', ref: '${'0'.repeat(40)}' } } },
});
`;

  return { 'deployment.ts': deployment, 'prompts/fix.md': 'Fix {{ title }}.\n' };
}
