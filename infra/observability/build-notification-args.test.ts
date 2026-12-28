import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { buildNotificationArgs } from './build-notification-args.ts';

test('it posts owner alerts after 30 minutes and AlertUnclaimed at once to the backup channel, and stops every other alert at a muted last policy', () => {
  const url = output('https://discord.example/api/webhooks/1/secret');

  expect(buildNotificationArgs(url)).toStrictEqual({
    contactPoints: {
      nowhere: {
        name: 'nowhere',
        webhooks: [{ url: 'http://127.0.0.1:1/', disableResolveMessage: true }],
      },
      ownerBackup: { name: 'owner-backup', discords: [{ url, disableResolveMessage: true }] },
    },
    muteTiming: {
      name: 'always',
      intervals: [{ times: [{ start: '00:00', end: '24:00' }] }],
    },
    policy: {
      contactPoint: 'nowhere',
      groupBies: ['grafana_folder', 'alertname'],
      policies: [
        {
          matchers: [{ label: 'acts', match: '=', value: 'owner' }],
          contactPoint: 'owner-backup',
          groupWait: '30m',
          groupBies: ['...'],
          repeatInterval: '24h',
          continue: false,
        },
        {
          matchers: [{ label: 'alertname', match: '=', value: 'AlertUnclaimed' }],
          contactPoint: 'owner-backup',
          groupWait: '0s',
          groupBies: ['...'],
          repeatInterval: '24h',
          continue: false,
        },
        {
          matchers: [{ label: 'alertname', match: '=~', value: '.+' }],
          contactPoint: 'nowhere',
          muteTimings: ['always'],
          continue: false,
        },
      ],
    },
  });
});
