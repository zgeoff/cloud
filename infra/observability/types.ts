import type { Output } from '@pulumi/pulumi';
import type { ATCDaemonEndpoint } from '../inputs/index.ts';

// the stack's services that the rules and their probes are built from
export interface AlertRuleInputs {
  readonly atcDaemons?: readonly ATCDaemonEndpoint[] | undefined;

  readonly nixieReadinessURL?: string | undefined;
}

// what the Grafana MCP server of boxxy's bug builds holds: the Viewer token it reads Grafana with,
// and the token that each caller must send
export interface GrafanaMCPAgentsTokens {
  readonly viewer: Output<string>;
  readonly caller: Output<string>;
}

// One alert rule that Grafana evaluates. Grafana's rule groups and the Prometheus rule file that
// promtool tests are both built from it, so a rule has one copy.
export type GrafanaRule = WatchedRule | AlertPathRule;

export type GrafanaFolder = GrafanaRule['folder'];

export interface WatchedRule extends RuleBase {
  readonly folder: 'cluster' | 'host' | 'services' | 'security';
  readonly acts: 'agent' | 'owner' | 'none';

  // the repo the fix goes in, as owner/name; required when acts is 'agent'
  readonly repo?: string;
}

// read by the stu watcher only, so it carries no acts label and the hq feed never selects it
export interface AlertPathRule extends RuleBase {
  readonly folder: 'alert-path';

  // an annotation that carries the query's value, rendered again at each evaluation
  readonly scrapedAt?: string;

  // the rule alerts when its query fails, in place of keeping its last state
  readonly queryFailure?: 'alerting';
}

interface RuleBase {
  // PascalCase, unique across every folder
  readonly name: string;

  // PromQL over the Prometheus datasource
  readonly query: string;

  // Grafana's threshold step over the query's value
  readonly threshold: { readonly op: '>' | '<' | '==' | '!='; readonly value: number };

  // '0m' to '15m'; '0m' only with eventCount
  readonly for: string;

  // the query counts events over a range window, such as increase(x[5m]), and clears as it rolls
  readonly eventCount?: true;

  // 'alerting' only on a rule that watches for missing data
  readonly noData: 'alerting' | 'ok';

  // the written target or declared schedule the threshold comes from
  readonly target: string;

  // the item's title: the symptom with its number, never the rule name
  readonly summary: string;

  // what missed its target, and what is at risk
  readonly impact: string;

  readonly firstStep: string;

  // the panel, as folder / dashboard / panel
  readonly dashboard: string;

  // LogQL for the evidence; left out only when the fault has no logs
  readonly logQuery?: string;

  // the condition that ends the episode
  readonly clears: string;

  // the case that needs the owner's authority or hands; required when acts is 'owner'
  readonly ownerIf?: string;

  // a link into docs/runbooks
  readonly runbook?: string;
}
