import { expect, test } from 'bun:test';
import { isRecord } from '@zgeoff/std';
import { buildSecurityDashboard } from './build-security-dashboard.ts';
import { securityRules } from './security-rules.ts';

test('it holds a panel for each panel a security rule names', () => {
  const dashboard = buildSecurityDashboard();
  const panels: unknown[] = Array.isArray(dashboard['panels']) ? dashboard['panels'] : [];

  const panelRefs = panels.flatMap((panel) =>
    isRecord(panel) && typeof panel['title'] === 'string'
      ? [`${String(dashboard['title'])} / security / ${panel['title']}`]
      : [],
  );

  expect(panelRefs).toIncludeAllMembers(securityRules.map((rule) => rule.dashboard));
});
