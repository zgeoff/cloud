import { expect, test } from 'bun:test';
import { defineRule } from './define-rule.ts';

test('it returns a rule that passes every check unchanged', () => {
  const rule = {
    name: 'DiskFull',
    folder: 'cluster',
    query: 'disk_free_ratio',
    threshold: { op: '<', value: 0.1 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each disk keeps 10% free',
    summary: 'the disk is {{ $value }} free',
    impact: 'Writes fail once it fills.',
    firstStep: 'Find what grew.',
    dashboard: 'General / Disks / Free',
    clears: 'The disk has 10% free.',
  } as const;

  expect(defineRule(rule)).toBe(rule);
});

test('it accepts an event-counting rule with no hold', () => {
  const rule = {
    name: 'SignInFailed',
    folder: 'security',
    query: 'failed_sign_ins',
    threshold: { op: '>', value: 0 },
    for: '0m',
    eventCount: true,
    noData: 'ok',
    acts: 'none',
    target: 'no sign-in fails',
    summary: '{{ $value }} sign-ins failed',
    impact: 'An audit record.',
    firstStep: 'None needed.',
    dashboard: 'security / security / Sign-ins',
    clears: '5m pass with no failure.',
  } as const;

  expect(defineRule(rule)).toBe(rule);
});

test('it accepts an alert-path rule with no acts or repo', () => {
  const rule = {
    name: 'PathAlive',
    folder: 'alert-path',
    query: 'vector(1)',
    threshold: { op: '>', value: 0 },
    for: '1m',
    noData: 'alerting',
    target: 'the path evaluates',
    summary: 'the alert path is alive',
    impact: 'None while it fires.',
    firstStep: 'None while it fires.',
    dashboard: 'General / Prometheus / Overview / Targets',
    clears: 'Never.',
  } as const;

  expect(defineRule(rule)).toBe(rule);
});

test.each([
  { field: 'summary', reason: /summary is empty/u },
  { field: 'impact', reason: /impact is empty/u },
  { field: 'firstStep', reason: /firstStep is empty/u },
  { field: 'dashboard', reason: /dashboard is empty/u },
  { field: 'clears', reason: /clears is empty/u },
  { field: 'target', reason: /target is empty/u },
])('it refuses a rule whose $field is blank', (row) => {
  const rule = {
    name: 'DiskFull',
    folder: 'cluster',
    query: 'disk_free_ratio',
    threshold: { op: '<', value: 0.1 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each disk keeps 10% free',
    summary: 'the disk is {{ $value }} free',
    impact: 'Writes fail once it fills.',
    firstStep: 'Find what grew.',
    dashboard: 'General / Disks / Free',
    clears: 'The disk has 10% free.',
    [row.field]: '  ',
  } as const;

  expect(() => defineRule(rule)).toThrowWithMessage(Error, row.reason);
});

test.each([
  { name: 'diskFull', case: 'starts lowercase' },
  { name: 'Disk_Full', case: 'holds an underscore' },
  { name: `D${'a'.repeat(40)}`, case: 'is over 40 characters' },
])('it refuses a rule whose name $case', (row) => {
  const rule = {
    name: row.name,
    folder: 'cluster',
    query: 'disk_free_ratio',
    threshold: { op: '<', value: 0.1 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each disk keeps 10% free',
    summary: 'the disk is {{ $value }} free',
    impact: 'Writes fail once it fills.',
    firstStep: 'Find what grew.',
    dashboard: 'General / Disks / Free',
    clears: 'The disk has 10% free.',
  } as const;

  expect(() => defineRule(rule)).toThrowWithMessage(Error, /not PascalCase of at most 40/u);
});

test('it refuses a rule whose summary holds its name', () => {
  const rule = {
    name: 'DiskFull',
    folder: 'cluster',
    query: 'disk_free_ratio',
    threshold: { op: '<', value: 0.1 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each disk keeps 10% free',
    summary: 'DiskFull fired',
    impact: 'Writes fail once it fills.',
    firstStep: 'Find what grew.',
    dashboard: 'General / Disks / Free',
    clears: 'The disk has 10% free.',
  } as const;

  expect(() => defineRule(rule)).toThrowWithMessage(Error, /summary holds the rule name/u);
});

test.each([
  { for: '5 minutes', reason: /not a duration/u },
  { for: '16m', reason: /over 15m/u },
  { for: '1h', reason: /over 15m/u },
  { for: '0m', reason: /0m without eventCount/u },
])('it refuses a rule held for $for', (row) => {
  const rule = {
    name: 'DiskFull',
    folder: 'cluster',
    query: 'disk_free_ratio',
    threshold: { op: '<', value: 0.1 },
    for: row.for,
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each disk keeps 10% free',
    summary: 'the disk is {{ $value }} free',
    impact: 'Writes fail once it fills.',
    firstStep: 'Find what grew.',
    dashboard: 'General / Disks / Free',
    clears: 'The disk has 10% free.',
  } as const;

  expect(() => defineRule(rule)).toThrowWithMessage(Error, row.reason);
});

test('it refuses an owner rule with no ownerIf', () => {
  const rule = {
    name: 'DiskFull',
    folder: 'cluster',
    query: 'disk_free_ratio',
    threshold: { op: '<', value: 0.1 },
    for: '5m',
    noData: 'ok',
    acts: 'owner',
    target: 'each disk keeps 10% free',
    summary: 'the disk is {{ $value }} free',
    impact: 'Writes fail once it fills.',
    firstStep: 'Find what grew.',
    dashboard: 'General / Disks / Free',
    clears: 'The disk has 10% free.',
  } as const;

  expect(() => defineRule(rule)).toThrowWithMessage(Error, /owner rule has no ownerIf/u);
});

test('it refuses an agent rule with no repo', () => {
  const rule = {
    name: 'DiskFull',
    folder: 'cluster',
    query: 'disk_free_ratio',
    threshold: { op: '<', value: 0.1 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    target: 'each disk keeps 10% free',
    summary: 'the disk is {{ $value }} free',
    impact: 'Writes fail once it fills.',
    firstStep: 'Find what grew.',
    dashboard: 'General / Disks / Free',
    clears: 'The disk has 10% free.',
  } as const;

  expect(() => defineRule(rule)).toThrowWithMessage(Error, /agent rule has no repo/u);
});

test('it refuses an agent rule whose repo boxxy does not manage, and says to label it owner', () => {
  const rule = {
    name: 'DiskFull',
    folder: 'cluster',
    query: 'disk_free_ratio',
    threshold: { op: '<', value: 0.1 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    repo: 'someone/else',
    target: 'each disk keeps 10% free',
    summary: 'the disk is {{ $value }} free',
    impact: 'Writes fail once it fills.',
    firstStep: 'Find what grew.',
    dashboard: 'General / Disks / Free',
    clears: 'The disk has 10% free.',
  } as const;

  expect(() => defineRule(rule)).toThrowWithMessage(
    Error,
    /repo someone\/else is not a repo boxxy manages; label the rule owner/u,
  );
});
