import { expect, test } from 'bun:test';
import { pick } from '@zgeoff/std';
import { buildGrafanaRules } from './build-grafana-rules.ts';
import type { WatchedRule } from './types.ts';

test('it refuses two daemons whose names make the same rule name', () => {
  expect(() =>
    buildGrafanaRules({
      atcDaemons: [
        { name: 'home-pc', address: '100.67.122.120:8415', acts: 'none' },
        { name: 'home_pc', address: '100.67.122.121:8415', acts: 'none' },
      ],
    }),
  ).toThrowWithMessage(Error, /alert rule names repeat: ATCDaemonUnreachableHomePc/u);
});

test('it refuses a daemon list without the PC, whose probe AlertUnclaimed reads', () => {
  expect(() =>
    buildGrafanaRules({
      atcDaemons: [{ name: 'geoffcloud-ovh', address: '100.69.47.33:8415', acts: 'agent' }],
    }),
  ).toThrowWithMessage(
    Error,
    /^no atc daemon is at the PC's address 100\.67\.122\.120; AlertUnclaimed reads its probe, so list the PC's daemon in atcGateway\.daemons$/u,
  );
});

test('it gives each daemon a rule, which reaches an agent only for a critical daemon', () => {
  const rules = buildGrafanaRules({
    atcDaemons: [
      { name: 'geoffcloud-ovh', address: '100.69.47.33:8415', acts: 'agent' },
      { name: 'home-pc', address: '100.67.122.120:8415', acts: 'none' },
    ],
  });

  expect(
    rules
      .filter((rule): rule is WatchedRule => rule.name.startsWith('ATCDaemonUnreachable'))
      .map((rule) => pick(rule, ['name', 'folder', 'acts'])),
  ).toStrictEqual([
    { name: 'ATCDaemonUnreachableGeoffcloudOvh', folder: 'services', acts: 'agent' },
    { name: 'ATCDaemonUnreachableHomePc', folder: 'services', acts: 'none' },
  ]);
});

test("it links to the journal of the server at each daemon's address even under another name", () => {
  const rules = buildGrafanaRules({
    atcDaemons: [
      { name: 'west', address: '100.69.47.33:8415', acts: 'agent' },
      { name: 'east', address: '100.77.108.100:8415', acts: 'agent' },
      { name: 'desk', address: '100.67.122.120:8415', acts: 'none' },
    ],
  });

  expect(
    rules
      .filter((rule) => rule.name.startsWith('ATCDaemonUnreachable'))
      .map((rule) => rule.logQuery),
  ).toStrictEqual([
    '{job="journal", host="geoffcloud-ovh", unit=~"atc.*"}',
    '{job="journal", host="geoffcloud-home", unit=~"atc.*"}',
    undefined,
  ]);
});

test('it leaves out the nixie rules when no readiness URL is set', () => {
  const workload = buildGrafanaRules().find((rule) => rule.name === 'WorkloadUnavailable');

  expect(workload?.query).not.toContain('nixie');

  expect(buildGrafanaRules().map((rule) => rule.name)).not.toIncludeAnyMembers([
    'NixieUnavailable',
    'NixieDegraded',
  ]);
});

test('it watches availability and degraded health for the unified service', () => {
  const rules = buildGrafanaRules({ nixieReadinessURL: 'http://example.test/ready' });
  const names = rules.map((rule) => rule.name).filter((name) => name.startsWith('Nixie'));

  expect(names).toStrictEqual(['NixieUnavailable', 'NixieDegraded']);
});

test("it stays quiet on the home server's pools when no run has read any", () => {
  const rule = buildGrafanaRules().find((entry) => entry.name === 'HomePoolUnhealthy');

  expect(rule?.noData).toBe('ok');
});

test('it puts missing alert feed polls on the alert path with time for polling to resume', () => {
  const rule = buildGrafanaRules().find((entry) => entry.name === 'AlertFeedStale');

  expect(rule && pick(rule, ['folder', 'for', 'noData', 'threshold'])).toStrictEqual({
    folder: 'alert-path',
    for: '8m',
    noData: 'ok',
    threshold: { op: '==', value: 0 },
  });
});
