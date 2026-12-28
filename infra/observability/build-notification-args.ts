import type { Input } from '@pulumi/pulumi';
import type { alerting } from '@pulumiverse/grafana';
import { alertUnclaimedName } from './build-alert-unclaimed-rule.ts';

interface NotificationArgs {
  readonly contactPoints: {
    readonly nowhere: alerting.ContactPointArgs;
    readonly ownerBackup: alerting.ContactPointArgs;
  };
  readonly muteTiming: alerting.MuteTimingArgs;
  readonly policy: alerting.NotificationPolicyArgs;
}

// how long an owner alert waits for the stu watcher's agent before the backup channel posts it
export const ownerBackupWaitMinutes = 30;
const nowhere = 'nowhere';
const ownerBackup = 'owner-backup';
const muteTimingName = 'always';

// One post per alert instance, and again a day later while it fires. Grafana rewrites a duration in
// the largest units that fit, such as 24h as 1d and 90m as 1h30m. Write each duration here in the
// form Grafana returns, or every drift check reports a change nobody made.
const onePostPerAlert = { groupBies: ['...'], repeatInterval: '1d' };

// Grafana refuses a mute timing on the default policy, so a last child policy matches every other
// alert, stops there, and is muted all day. Its webhook goes to a port nothing serves.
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
          groupWait: `${ownerBackupWaitMinutes}m`,
          ...onePostPerAlert,
          continue: false,
        },
        {
          matchers: [{ label: 'alertname', match: '=', value: alertUnclaimedName }],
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
