import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// scripts/install-alert-tools.ts resolves the same folder, and infra can't import from scripts.
export function resolveAlertToolsDir(): string {
  const cacheHome = process.env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache');

  return resolve(process.env['ALERT_TOOLS_DIR'] ?? join(cacheHome, 'cloud-alert-tools'));
}
