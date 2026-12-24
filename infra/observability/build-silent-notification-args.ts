import type { alerting } from '@pulumiverse/grafana';

interface SilentNotificationArgs {
  readonly contactPoint: alerting.ContactPointArgs;
  readonly muteTiming: alerting.MuteTimingArgs;
  readonly policy: alerting.NotificationPolicyArgs;
}

const contactPointName = 'nowhere';
const muteTimingName = 'always';

// Grafana refuses a mute timing on the default policy, so one child policy matches every alert,
// stops there, and is muted all day. Its webhook goes to a port nothing serves, should the mute
// ever lapse.
export function buildSilentNotificationArgs(): SilentNotificationArgs {
  return {
    contactPoint: {
      name: contactPointName,
      webhooks: [{ url: 'http://127.0.0.1:1/', disableResolveMessage: true }],
    },
    muteTiming: {
      name: muteTimingName,
      intervals: [{ times: [{ start: '00:00', end: '24:00' }] }],
    },
    policy: {
      contactPoint: contactPointName,
      groupBies: ['grafana_folder', 'alertname'],
      policies: [
        {
          matchers: [{ label: 'alertname', match: '=~', value: '.+' }],
          contactPoint: contactPointName,
          muteTimings: [muteTimingName],
          continue: false,
        },
      ],
    },
  };
}
