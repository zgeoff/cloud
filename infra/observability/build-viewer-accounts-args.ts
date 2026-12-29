import type { oss } from '@pulumiverse/grafana';

interface ViewerAccountArgs extends oss.ServiceAccountArgs {
  readonly name: string;
  readonly role: 'Viewer';
}

export function buildViewerAccountsArgs(): ViewerAccountArgs[] {
  return [
    { name: 'mcp-viewer', role: 'Viewer' },
    { name: 'stu-watch', role: 'Viewer' },

    // the hq alert feed in boxxy's server, which reads Grafana's alert list and rules
    { name: 'boxxy-alert-feed', role: 'Viewer' },
  ];
}
