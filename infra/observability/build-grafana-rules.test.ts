import { expect, test } from 'bun:test';
import { pick } from '@zgeoff/std';
import { buildGrafanaRules } from './build-grafana-rules.ts';
import type { WatchedRule } from './types.ts';

test('it refuses two daemons whose names make the same rule name', () => {
  expect(() =>
    buildGrafanaRules({
      atcDaemons: [
        { name: 'home-pc', address: '100.67.122.120:8415', alertSeverity: 'warning' },
        { name: 'home_pc', address: '100.67.122.121:8415', alertSeverity: 'warning' },
      ],
    }),
  ).toThrowWithMessage(Error, /alert rule names repeat: ATCDaemonUnreachableHomePc/u);
});

test('it gives each daemon a rule, which reaches an agent only for a critical daemon', () => {
  const rules = buildGrafanaRules({
    atcDaemons: [
      { name: 'geoffcloud-ovh', address: '100.69.47.33:8415', alertSeverity: 'critical' },
      { name: 'home-pc', address: '100.67.122.120:8415', alertSeverity: 'warning' },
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

test('it keeps every unrelated alert when nixie stops', () => {
  const inputs = {
    atcDaemons: [{ name: 'test', address: 'host.test:8080', alertSeverity: 'warning' }],
  } as const;

  const stopped = buildGrafanaRules({
    ...inputs,
    nixieReadinessURL: 'http://example.test/ready',
    nixieStopped: true,
  });

  expect(stopped).toStrictEqual(buildGrafanaRules(inputs));
});

test('it leaves out the nixie rules when no readiness URL is set', () => {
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
