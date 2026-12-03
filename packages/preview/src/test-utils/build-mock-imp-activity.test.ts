import { expect, test } from 'bun:test';
import { buildMockImpActivity } from './build-mock-imp-activity.ts';

test('it builds a default imp activity', () => {
  expect(buildMockImpActivity()).toStrictEqual({
    name: expect.toSatisfy((name: string) => /^pv-[\da-f]{8}-\d+$/u.test(name)),
    state: 'running',
    lastUsedAt: expect.toBeValidDate(),
  });
});

test('it applies overrides on top of the defaults', () => {
  expect(
    buildMockImpActivity({
      name: 'pv-0a1b2c3d-17',
      state: 'sleeping',
      lastUsedAt: new Date('2026-10-15T08:00:00Z'),
    }),
  ).toStrictEqual({
    name: 'pv-0a1b2c3d-17',
    state: 'sleeping',
    lastUsedAt: new Date('2026-10-15T08:00:00Z'),
  });
});
