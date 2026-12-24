import { boxxyManagedRepos } from './boxxy-managed-repos.ts';
import type { GrafanaRule } from './types.ts';

// Returns the rule unchanged once it passes the checks the observability design's Constraints
// list, so a rule that can't reach an agent in a usable shape fails the build.
export function defineRule<Rule extends GrafanaRule>(rule: Rule): Rule {
  const problems = collectRuleProblems(rule);

  if (problems.length > 0) {
    throw new Error(`alert rule ${rule.name} is refused:\n- ${problems.join('\n- ')}`);
  }

  return rule;
}

// Grafana caps a rule's uid at 40 characters, and each rule's uid is its name
const maxNameLength = 40;

function collectRuleProblems(rule: GrafanaRule): string[] {
  const texts = {
    summary: rule.summary,
    impact: rule.impact,
    firstStep: rule.firstStep,
    dashboard: rule.dashboard,
    clears: rule.clears,
    target: rule.target,
  };

  const problems = Object.entries(texts)
    .filter(([, text]) => text.trim() === '')
    .map(([field]) => `${field} is empty; write the text the alert's reader needs`);

  if (!/^[A-Z][A-Za-z0-9]*$/u.test(rule.name) || rule.name.length > maxNameLength) {
    problems.push(`the name is not PascalCase of at most ${maxNameLength} letters and digits`);
  }

  if (rule.name !== '' && rule.summary.includes(rule.name)) {
    problems.push('summary holds the rule name; state the symptom with its number instead');
  }

  problems.push(...collectForProblems(rule));

  if (rule.folder === 'alert-path') {
    return problems;
  }

  if (rule.acts === 'owner' && (rule.ownerIf ?? '').trim() === '') {
    problems.push('an owner rule has no ownerIf; say what needs the owner');
  }

  if (rule.acts === 'agent' && rule.repo === undefined) {
    problems.push('an agent rule has no repo; name the repo its fix goes in');
  }

  if (rule.acts === 'agent' && rule.repo !== undefined && !boxxyManagedRepos.includes(rule.repo)) {
    problems.push(
      `repo ${rule.repo} is not a repo boxxy manages; label the rule owner, so Stu hears it first`,
    );
  }

  return problems;
}

const maxForSeconds = 15 * 60;

function collectForProblems(rule: GrafanaRule): string[] {
  const seconds = toDurationSeconds(rule.for);

  if (seconds === undefined) {
    return [`for ${rule.for} is not a duration such as 5m`];
  }

  if (seconds > maxForSeconds) {
    return [`for ${rule.for} is over 15m; a rule that waits longer reaches its agent too late`];
  }

  if (seconds === 0 && rule.eventCount !== true) {
    return [
      'for is 0m without eventCount; only a rule that counts events over a window clears by itself',
    ];
  }

  return [];
}

function toDurationSeconds(duration: string): number | undefined {
  const parts = /^(?<count>\d+)(?<unit>[smh])$/u.exec(duration)?.groups;

  const unitSeconds = new Map([
    ['s', 1],
    ['m', 60],
    ['h', 3600],
  ]);

  const unit = unitSeconds.get(parts?.['unit'] ?? '');

  return parts === undefined || unit === undefined ? undefined : Number(parts['count']) * unit;
}
