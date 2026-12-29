import { alertFeedPlugin, alertFiring } from '@zgeoff/boxxy-alert-feed';
import type { AlertFeedServerPlugin } from '@zgeoff/boxxy-alert-feed/server';

// The alert feed plug-in with a feed that never reads Grafana and delivers nothing. The server
// refuses a deployment whose source listens for an event that no feed serves, and hq's deployment
// files bugs on `alert-firing`, so the install serves the event with this feed while the owner
// keeps the alert feed off.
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
