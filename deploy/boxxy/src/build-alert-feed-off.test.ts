import { expect, mock, test } from 'bun:test';
import { buildAlertFeedOff } from './build-alert-feed-off.ts';

test('it serves the alert-firing event with a feed that delivers nothing and stops at once', async () => {
  const part = buildAlertFeedOff();
  const deliver = mock(async () => ({ kind: 'filed' as const, items: [] }));
  const running = part.feeds['alert-firing']?.start(deliver);

  await running?.stop();

  expect({
    plugin: part.plugin.name,
    feeds: Object.keys(part.feeds),
    deliveries: deliver.mock.calls.length,
  }).toStrictEqual({ plugin: 'boxxy-alert-feed', feeds: ['alert-firing'], deliveries: 0 });
});
