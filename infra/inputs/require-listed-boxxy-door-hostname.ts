import { exposure } from '@zgeoff/cloud-topology';

// The door's name must be the one the registry lists for it, so the tunnel never carries the
// door's route on another service's name, such as the file drop's or the server's tailnet name.
export function requireListedBoxxyDoorHostname(key: string, hostname: string): void {
  const isListed = exposure.entries.some(
    (entry) =>
      entry.kind === 'tunnel-hostname' &&
      entry.name === 'boxxy-door' &&
      entry.hostname === hostname,
  );

  if (!isListed) {
    throw new Error(
      `stack config "${key}" needs the boxxy-door tunnel-hostname entry for ${hostname} in packages/topology/exposure.json`,
    );
  }
}
