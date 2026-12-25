import { expect, test } from 'bun:test';
import { buildGrafanaRules } from '../../observability/build-grafana-rules.ts';
import { grafanaRuleCases } from './grafana-rule-cases.ts';

// Heartbeat never clears, and PrometheusUnreachable fires on a failed query, which promtool can't
// make, so it is checked by hand against a Grafana whose Prometheus is stopped.
test('it gives every rule a case that fires it, and every rule but Heartbeat one that clears it', () => {
  const ruleNames = buildGrafanaRules(grafanaRuleCases.inputs)
    .map((rule) => rule.name)
    .filter((name) => name !== 'PrometheusUnreachable');

  expect({
    fires: [
      ...new Set(
        grafanaRuleCases.cases.filter((row) => row.outcome === 'fires').map((row) => row.rule),
      ),
    ].toSorted(),
    clears: [
      ...new Set(
        grafanaRuleCases.cases.filter((row) => row.outcome === 'clears').map((row) => row.rule),
      ),
    ].toSorted(),
  }).toStrictEqual({
    fires: ruleNames.toSorted(),
    clears: ruleNames.filter((name) => name !== 'Heartbeat').toSorted(),
  });
});
