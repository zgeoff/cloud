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
    kinds: [
      'github:pull_request',
      'github:pull_request_review',
      'github:review_comment',
      'github:review_thread',
      'github:issue_comment',
      'github:issue',
      'github:repo',
      'github:release',
      'github:deploy',
      'boxxy:attempt',
    ],
    fields: {
      'github:pull_request': ['body'],
      'github:pull_request_review': ['body'],
      'github:review_comment': ['body'],
      'github:issue_comment': ['body'],
      'github:issue': ['body'],
      'boxxy:attempt': ['models'],
    },
  },
});
