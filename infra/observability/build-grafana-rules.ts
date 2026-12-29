import { alertPathRules } from './alert-path-rules.ts';
import { buildAlertUnclaimedRule } from './build-alert-unclaimed-rule.ts';
import { buildClusterRules } from './build-cluster-rules.ts';
import { buildServicesRules } from './build-services-rules.ts';
import { driveRules } from './drive-rules.ts';
import { homeCopyRules } from './home-copy-rules.ts';
import { hostOutcomeRules } from './host-outcome-rules.ts';
import { hostRules } from './host-rules.ts';
import { securityRules } from './security-rules.ts';
import type { AlertRuleInputs, GrafanaRule } from './types.ts';

// Every rule Grafana evaluates. A name names one rule across every folder, because the stu watcher,
// the hq feed and each rule's uid key on it. AlertUnclaimed reads the probe of the PC's atc daemon,
// so it needs the daemons.
export function buildGrafanaRules(inputs: AlertRuleInputs = {}): readonly GrafanaRule[] {
  const rules = [
    ...buildClusterRules(inputs.nixieReadinessURL !== undefined),
    ...hostRules,
    ...hostOutcomeRules,
    ...homeCopyRules,
    ...driveRules,
    ...buildServicesRules(inputs),
    ...securityRules,
    ...alertPathRules,
    ...(inputs.atcDaemons === undefined
      ? []
      : [buildAlertUnclaimedRule(alertPathRules, inputs.atcDaemons)]),
  ];

  const repeated = rules
    .map((rule) => rule.name)
    .filter((name, index, names) => names.indexOf(name) !== index);

  if (repeated.length > 0) {
    throw new Error(`alert rule names repeat: ${repeated.join(', ')}; give each rule its own name`);
  }

  return rules;
}
