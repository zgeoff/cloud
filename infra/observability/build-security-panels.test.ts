import { expect, test } from 'bun:test';
import { buildSecurityPanels } from './build-security-panels.ts';
import { securityEventWindow } from './security-event-window.ts';
import { securityRules } from './security-rules.ts';

test('it holds a panel for each panel a security rule names', () => {
  const panelRefs = buildSecurityPanels().map((panel) => `security / security / ${panel.title}`);

  expect(panelRefs).toIncludeAllMembers(securityRules.map((rule) => rule.dashboard));
});

test('it counts each panel with the event count that sees a first event', () => {
  expect(buildSecurityPanels().map((panel) => panel.expr)).toSatisfyAll(
    (expr: string) => expr.includes(' unless ') && expr.includes(` offset ${securityEventWindow}`),
  );
});
