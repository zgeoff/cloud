import type { oss } from '@pulumiverse/grafana';

export function buildViewerAccountArgs(name: string): oss.ServiceAccountArgs {
  return { name, role: 'Viewer' };
}
