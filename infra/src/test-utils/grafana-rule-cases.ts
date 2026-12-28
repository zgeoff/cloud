import type { AlertRuleInputs } from '../../observability/build-alert-rules.ts';
import { alertPathRuleCases } from './alert-path-rule-cases.ts';
import { clusterTargetRuleCases } from './cluster-target-rule-cases.ts';
import { clusterWorkloadRuleCases } from './cluster-workload-rule-cases.ts';
import { driveRuleCases } from './drive-rule-cases.ts';
import { hostRuleCases } from './host-rule-cases.ts';
import { securityRuleCases } from './security-rule-cases.ts';
import { servicesRuleCases } from './services-rule-cases.ts';
import type { GrafanaRuleCase } from './types.ts';

interface GrafanaRuleCases {
  readonly inputs: AlertRuleInputs;
  readonly cases: readonly GrafanaRuleCase[];
}

// The promtool cases of every Grafana rule, with the inputs the rules are built from for them.
export const grafanaRuleCases: GrafanaRuleCases = {
  inputs: {
    atcDaemons: [
      { name: 'geoffcloud-ovh', address: '100.69.47.33:8415', alertSeverity: 'critical' },
      { name: 'home-pc', address: '100.67.122.120:8415', alertSeverity: 'warning' },
    ],
    nixieReadinessURL: 'http://nixie.example.invalid/health/ready',
  },
  cases: [
    ...clusterWorkloadRuleCases,
    ...clusterTargetRuleCases,
    ...hostRuleCases,
    ...driveRuleCases,
    ...servicesRuleCases,
    ...securityRuleCases,
    ...alertPathRuleCases,
  ],
};
