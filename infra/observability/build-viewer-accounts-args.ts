import type { oss } from '@pulumiverse/grafana';

interface ViewerAccountArgs extends oss.ServiceAccountArgs {
  readonly name: string;
  readonly role: 'Viewer';
}

export function buildViewerAccountsArgs(): ViewerAccountArgs[] {
  return [
    { name: 'mcp-viewer', role: 'Viewer' },
    { name: 'stu-watch', role: 'Viewer' },
    { name: 'boxxy-alert-feed', role: 'Viewer' },
  ];
}
