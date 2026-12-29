import { expect, mock, test } from 'bun:test';
import invariant from 'tiny-invariant';
import { buildAlertFeedOff } from './build-alert-feed-off.ts';

test("it serves only the alert feed plug-in's alert-firing event", () => {
  const part = buildAlertFeedOff();

  expect({ plugin: part.plugin.name, feeds: Object.keys(part.feeds) }).toStrictEqual({
    plugin: 'boxxy-alert-feed',
    feeds: ['alert-firing'],
  });
});

test('it delivers nothing between its start and its stop', async () => {
  const feed = buildAlertFeedOff().feeds['alert-firing'];

  invariant(feed, 'the part serves alert-firing');

  const deliver = mock(async () => ({ kind: 'filed' as const, items: [] }));

  await feed.start(deliver).stop();

  expect(deliver.mock.calls).toStrictEqual([]);
});
