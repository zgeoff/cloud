import type { Input } from '@pulumi/pulumi';
import type { alerting } from '@pulumiverse/grafana';

interface NotificationArgs {
  readonly contactPoints: {
    readonly nowhere: alerting.ContactPointArgs;
    readonly ownerBackup: alerting.ContactPointArgs;
  };
  readonly muteTiming: alerting.MuteTimingArgs;
  readonly policy: alerting.NotificationPolicyArgs;
}

const nowhere = 'nowhere';
const ownerBackup = 'owner-backup';
const muteTimingName = 'always';

// one post per alert instance, and again a day later while it fires
const onePostPerAlert = { groupBies: ['...'], repeatInterval: '24h' };

// The owner's backup channel, for when Stu is offline: it hears an owner alert that still fires
// after 30 minutes, which the stu watcher has carried to Stu by then, and AlertUnclaimed at once,
// because the rule already waited for an agent. Grafana refuses a mute timing on the default
// policy, so a last child policy matches every other alert, stops there, and is muted all day. Its
// webhook goes to a port nothing serves, should the mute ever lapse.
export function buildNotificationArgs(backupWebhookURL: Input<string>): NotificationArgs {
  return {
    contactPoints: {
      nowhere: {
        name: nowhere,
        webhooks: [{ url: 'http://127.0.0.1:1/', disableResolveMessage: true }],
      },
      ownerBackup: {
        name: ownerBackup,
        discords: [{ url: backupWebhookURL, disableResolveMessage: true }],
      },
    },
    muteTiming: {
      name: muteTimingName,
      intervals: [{ times: [{ start: '00:00', end: '24:00' }] }],
    },
    policy: {
      contactPoint: nowhere,
      groupBies: ['grafana_folder', 'alertname'],
      policies: [
        {
          matchers: [{ label: 'acts', match: '=', value: 'owner' }],
          contactPoint: ownerBackup,
          groupWait: '30m',
          ...onePostPerAlert,
          continue: false,
        },
        {
          matchers: [{ label: 'alertname', match: '=', value: 'AlertUnclaimed' }],
          contactPoint: ownerBackup,
          groupWait: '0s',
          ...onePostPerAlert,
          continue: false,
        },
        {
          matchers: [{ label: 'alertname', match: '=~', value: '.+' }],
          contactPoint: nowhere,
          muteTimings: [muteTimingName],
          continue: false,
        },
      ],
    },
  };
}
