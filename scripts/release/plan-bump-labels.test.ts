import { expect, test } from 'bun:test';
import { getReleaseRecord } from '../src/test-utils/get-release-record.ts';
import { planBumpLabels } from './plan-bump-labels.ts';

test('it lets a patch update merge on its own', () => {
  expect(planBumpLabels('2.3.1', ['2.3.0', '2.3.0'], [])).toStrictEqual([
    'update:patch',
    'auto-merge',
  ]);
});

test('it lets a minor update from 1.0 on merge on its own', () => {
  expect(planBumpLabels('1.4.0', ['1.3.2'], [])).toStrictEqual(['update:minor', 'auto-merge']);
});

test('it holds a minor update to a 0.x release for review', () => {
  expect(planBumpLabels('0.32.0', ['0.31.0', '0.31.0'], [])).toStrictEqual([
    'update:minor',
    'needs-review',
  ]);
});

test('it holds a patch update to a 0.x release only when a flag says so', () => {
  expect(planBumpLabels('0.31.1', ['0.31.0'], [])).toStrictEqual(['update:patch', 'auto-merge']);
});

test('it holds a major update for review', () => {
  expect(planBumpLabels('5.0.0', ['4.11.0'], [])).toStrictEqual(['update:major', 'needs-review']);
});

test('it counts 0.9 to 1.0 as a major update', () => {
  expect(planBumpLabels('1.0.0', ['0.9.4'], [])).toStrictEqual(['update:major', 'needs-review']);
});

test('it keeps both informational labels on an automatic patch', () => {
  expect(
    planBumpLabels('2.3.1', ['2.3.0'], ['migrations', 'sandbox-images-changed']),
  ).toStrictEqual(['update:patch', 'migrations', 'sandbox-images-changed', 'auto-merge']);
});

test('it prints the changed sandbox images flag and lets its patch update merge on its own', () => {
  expect(planBumpLabels('2.3.1', ['2.3.0'], ['sandbox-images-changed'])).toStrictEqual([
    'update:patch',
    'sandbox-images-changed',
    'auto-merge',
  ]);
});

test('it labels the largest step across the pins', () => {
  expect(planBumpLabels('5.0.0', ['4.11.0', '4.9.2', '5.0.0'], [])).toStrictEqual([
    'update:major',
    'needs-review',
  ]);
});

test('it ignores pins at the version or newer', () => {
  expect(planBumpLabels('4.12.1', ['4.12.0', '5.0.0', '4.12.1'], [])).toStrictEqual([
    'update:patch',
    'auto-merge',
  ]);
});

test('it compares versions as numbers, not text', () => {
  expect(planBumpLabels('4.10.0', ['4.9.0'], [])).toStrictEqual(['update:minor', 'auto-merge']);
});

test('it fails when no pin is older than the version', () => {
  expect(planBumpLabels('4.12.0', ['4.12.0', '4.13.0'], [])).toStrictEqual(
    new Error('no pinned version is older than 4.12.0'),
  );
});

test('it rejects a pin that is not a release version', () => {
  expect(planBumpLabels('4.12.0', ['4.11.0', 'v4.11.0'], [])).toStrictEqual(
    new Error("not a release version: 'v4.11.0'"),
  );
});

test('it rejects a version that is not a release version', () => {
  expect(planBumpLabels('latest', ['4.11.0'], [])).toStrictEqual(
    new Error("not a release version: 'latest'"),
  );
});

test('it lets a minor update to a 0.x release merge on its own when the record says so', () => {
  expect(planBumpLabels('0.172.0', ['0.160.1'], [], { mergeZeroMinors: true })).toStrictEqual([
    'update:minor',
    'auto-merge',
  ]);
});

test('it holds a major update for review even when the record lets 0.x minors merge', () => {
  expect(planBumpLabels('1.0.0', ['0.9.4'], [], { mergeZeroMinors: true })).toStrictEqual([
    'update:major',
    'needs-review',
  ]);
});

test('it lets a major update merge on its own when the record merges majors', () => {
  expect(planBumpLabels('1.0.0', ['0.9.4'], [], { mergeMajors: true })).toStrictEqual([
    'update:major',
    'auto-merge',
  ]);
});

test('it holds a 0.x minor update for review when the record merges only majors', () => {
  expect(planBumpLabels('0.32.0', ['0.31.0'], [], { mergeMajors: true })).toStrictEqual([
    'update:minor',
    'needs-review',
  ]);
});

test('it holds a flagged major update for review even when the record merges majors', () => {
  expect(
    planBumpLabels('1.0.0', ['0.9.4'], ['unverified-history'], { mergeMajors: true }),
  ).toStrictEqual(['update:major', 'unverified-history', 'needs-review']);
});

test.each([
  ['0.8.0', 'minor'],
  ['1.0.0', 'major'],
])('it merges stable nixie %s with migrations on green', (version, step) => {
  const record = getReleaseRecord('nixie');

  expect(record.mergeEveryRelease).toBeUndefined();

  expect(planBumpLabels(version, ['0.7.0'], ['migrations'], record)).toStrictEqual([
    `update:${step}`,
    'migrations',
    'auto-merge',
  ]);
});

test.each([
  { update: 'major', version: '10.0.0', pinned: '9.4.0' },
  { update: 'minor', version: '0.32.0', pinned: '0.31.0' },
  { update: 'patch', version: '9.0.0-rc.8', pinned: '9.0.0-rc.7' },
])('it lets a $update update merge on its own when the record merges every release', (row) => {
  expect(planBumpLabels(row.version, [row.pinned], [], { mergeEveryRelease: true })).toStrictEqual([
    `update:${row.update}`,
    'auto-merge',
  ]);
});
