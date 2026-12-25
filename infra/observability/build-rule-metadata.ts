import type { GrafanaRule } from './types.ts';

interface RuleMetadata {
  readonly labels: Readonly<Record<string, string>>;

  // in Prometheus's template language, where $value is the query's value
  readonly annotations: Readonly<Record<string, string>>;
}

// The labels and annotations both readers get with each alert: acts and repo as labels on a watched
// rule, and every text field as an annotation.
export function buildRuleMetadata(rule: GrafanaRule): RuleMetadata {
  const texts: Record<string, string | undefined> = {
    summary: rule.summary,
    impact: rule.impact,
    firstStep: rule.firstStep,
    target: rule.target,
    dashboard: rule.dashboard,
    logQuery: rule.logQuery,
    clears: rule.clears,
    ownerIf: rule.ownerIf,
    runbook: rule.runbook,
    scrapedAt: rule.folder === 'alert-path' ? rule.scrapedAt : undefined,
  };

  const annotations = Object.fromEntries(
    Object.entries(texts).flatMap(([key, text]) => (text === undefined ? [] : [[key, text]])),
  );

  if (rule.folder === 'alert-path') {
    return { labels: {}, annotations };
  }

  return {
    labels: { acts: rule.acts, ...(rule.repo === undefined ? {} : { repo: rule.repo }) },
    annotations,
  };
}
