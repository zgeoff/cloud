import { exposure } from '@zgeoff/cloud-topology';

// A name that serves a route with no credential check of its own, such as /rpc, must be one the
// registry keeps on the tailnet.
export function requireListedTailnetHostname(key: string, hostname: string): void {
  const isListed = exposure.entries.some(
    (entry) => entry.kind === 'tailnet-hostname' && entry.hostname === hostname,
  );

  if (!isListed) {
    throw new Error(
      `stack config "${key}" needs a tailnet-hostname entry for ${hostname} in packages/topology/exposure.json`,
    );
  }
}
