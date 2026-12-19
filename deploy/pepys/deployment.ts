import { coreToolNames, defineDeployment } from '@pepys/kit';
import { githubPlugin } from '@pepys/source-github';
import { telemetryPlugin } from '@pepys/source-telemetry';
import { pepysPlugin } from '@zgeoff/boxxy-pepys';
import { telemetryTools } from './telemetry-tools.ts';

export const deployment = defineDeployment({
  name: 'cloud',
  feeds: ['github_workflow_status'],
  plugins: [githubPlugin, { ...telemetryPlugin, tools: telemetryTools }, pepysPlugin],
  mcp: {
    tools: [
      ...coreToolNames,
      'pepys_github_delivery',
      'pepys_telemetry_usage',
      'pepys_telemetry_requests',
      'pepys_boxxy_cost',
      'pepys_boxxy_timeline',
      'pepys_boxxy_compare',
    ],
    kinds: ['github:pull_request', 'github:release', 'github:deploy', 'boxxy:attempt'],
    fields: { 'github:pull_request': ['body'], 'boxxy:attempt': ['models'] },
  },
});
