import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// The folder that scripts/install-alert-tools.ts installs the pinned alert tools and the chart into,
// resolved as that script resolves it.
export function resolveAlertToolsDir(): string {
  const cacheHome = process.env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache');

  return resolve(process.env['ALERT_TOOLS_DIR'] ?? join(cacheHome, 'cloud-alert-tools'));
}
