import { expect, test } from 'bun:test';
import { buildSilentNotificationArgs } from './build-silent-notification-args.ts';

test('it sends every alert to one child policy that is muted all day and stops there', () => {
  expect(buildSilentNotificationArgs()).toStrictEqual({
    contactPoint: {
      name: 'nowhere',
      webhooks: [{ url: 'http://127.0.0.1:1/', disableResolveMessage: true }],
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
          matchers: [{ label: 'alertname', match: '=~', value: '.+' }],
          contactPoint: 'nowhere',
          muteTimings: ['always'],
          continue: false,
        },
      ],
    },
  });
});
