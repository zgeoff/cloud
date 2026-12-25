import { alertPathRules } from './alert-path-rules.ts';
import type { AlertRuleInputs } from './build-alert-rules.ts';
import { buildServicesRules } from './build-services-rules.ts';
import { clusterRules } from './cluster-rules.ts';
import { driveRules } from './drive-rules.ts';
import { hostRules } from './host-rules.ts';
import { securityRules } from './security-rules.ts';
import type { GrafanaRule } from './types.ts';

// Every rule Grafana evaluates. A name names one rule across every folder, because the stu watcher,
// the hq feed and each rule's uid key on it.
export function buildGrafanaRules(inputs: AlertRuleInputs = {}): readonly GrafanaRule[] {
  const rules = [
    ...clusterRules,
    ...hostRules,
    ...driveRules,
    ...buildServicesRules(inputs),
    ...securityRules,
    ...alertPathRules,
  ];

  const repeated = rules
    .map((rule) => rule.name)
    .filter((name, index, names) => names.indexOf(name) !== index);

  if (repeated.length > 0) {
    throw new Error(`alert rule names repeat: ${repeated.join(', ')}; give each rule its own name`);
  }

  return rules;
}
