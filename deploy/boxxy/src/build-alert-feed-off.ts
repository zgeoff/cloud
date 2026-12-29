import { alertFeedPlugin, alertFiring } from '@zgeoff/boxxy-alert-feed';
import type { AlertFeedServerPlugin } from '@zgeoff/boxxy-alert-feed/server';

// The server requires a feed for every source's event, even when the install leaves polling off.
export function buildAlertFeedOff(): AlertFeedServerPlugin {
  return {
    plugin: alertFeedPlugin,
    hosts: {},
    functions: {},
    feeds: {
      [alertFiring.name]: {
        start: () => ({ stop: async () => {} }),
      },
    },
  };
}
