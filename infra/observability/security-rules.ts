import { atcSecurityEvents } from './atc-security-events.ts';
import { ownerBackupWaitMinutes } from './build-notification-args.ts';
import { defineRule } from './define-rule.ts';
import { securityEventWindow } from './security-event-window.ts';
import { toEventCount } from './to-event-count.ts';
import type { WatchedRule } from './types.ts';

const count = '{{ $value | printf "%.0f" }}';
const logQuery = '{namespace="atc"} |= "atc security"';

// An owner event keeps firing past the backup route's wait, so Grafana posts it to the backup
// channel even when the burst ends at once. Its value stays the largest count in one event window.
const ownerEventHold = `${ownerBackupWaitMinutes + 5}m`;

// The atc gateway's sign-in events, which Alloy counts from its logs. No rule watches for missing
// data, because no event is the normal state.
export const securityRules: readonly WatchedRule[] = [
  defineRule({
    name: 'ATCGatewaySignInStarted',
    ...buildAuditEvent('kind="authorize_started", outcome="accepted"', ['route']),
    summary: `The atc gateway accepted ${count} sign-in start(s) in the last ${securityEventWindow}`,
    dashboard: 'security / security / Sign-in starts',
  }),
  defineRule({
    name: 'ATCGatewayOwnerSignedIn',
    ...buildAuditEvent('kind="owner_auth", outcome="succeeded"', ['method', 'route']),
    summary: `The owner signed in to the atc gateway ${count} time(s) by {{ $labels.method }} in the last ${securityEventWindow}`,
    dashboard: 'security / security / Owner sign-ins',
  }),
  defineRule({
    name: 'ATCGatewayConsentAllowed',
    ...buildAuditEvent('kind="consent", outcome="allowed"', []),
    summary: `The owner allowed ${count} client consent(s) at the atc gateway in the last ${securityEventWindow}`,
    dashboard: 'security / security / Consents',
  }),
  defineRule({
    name: 'ATCGatewayConsentDenied',
    ...buildAuditEvent('kind="consent", outcome="denied"', ['reason']),
    summary: `The owner denied ${count} client consent(s) at the atc gateway, reason {{ $labels.reason }}, in the last ${securityEventWindow}`,
    dashboard: 'security / security / Consents',
  }),
  defineRule({
    name: 'ATCGatewayInvalidSignInRequests',
    ...buildAuditEvent('kind="authorize_invalid"', ['reason', 'route']),
    summary: `The atc gateway rejected ${count} invalid request(s), {{ $labels.reason }} on {{ $labels.route }}, in the last ${securityEventWindow}`,
    impact: 'Requests from the open internet that the gateway refused; a dashboard shows the rate.',
    dashboard: 'security / security / Invalid requests',
  }),
  defineRule({
    name: 'ATCGatewayOwnerAuthFailed',
    ...buildOwnerEvent('kind="owner_auth", outcome="failed"', ['method', 'reason', 'route']),
    summary: `${count} owner sign-in(s) to the atc gateway by {{ $labels.method }} failed with {{ $labels.reason }} in one ${securityEventWindow} window of the last ${ownerEventHold}`,
    dashboard: 'security / security / Owner sign-ins',
  }),
  defineRule({
    name: 'ATCGatewaySignInRateLimited',
    ...buildOwnerEvent('kind="authorize_started", outcome="rejected"', ['reason']),
    summary: `The atc gateway refused ${count} sign-in start(s) at its rate limit in one ${securityEventWindow} window of the last ${ownerEventHold}; the limit counts every client together, so no source is named`,
    dashboard: 'security / security / Sign-in starts',
  }),
  defineRule({
    name: 'ATCGatewaySecurityEventsSuppressed',
    ...buildPipelineEvent('kind="suppressed"', ['reason'], atcSecurityEvents.suppressedMetric),
    summary: `atc's burst cap dropped ${count} {{ $labels.reason }} event(s) in the last ${securityEventWindow}`,
    impact: 'The other sign-in alerts undercount the dropped events.',
    firstStep:
      "Read the gateway's logs for the burst of events, and check whether the cap or the source needs the fix.",
  }),
  defineRule({
    name: 'ATCGatewayUnrecognizedSecurityEvents',
    ...buildPipelineEvent('kind="other"', [], atcSecurityEvents.eventsMetric),
    summary: `${count} atc security line(s) did not match the event contract in the last ${securityEventWindow}`,
    impact: 'Alloy counted those lines without their fields, so the sign-in alerts miss them.',
    firstStep:
      "Compare the gateway's unmatched lines with atc's security-event contract, and update Alloy's parse to match.",
  }),
];

// an event only the record needs: it reaches nobody
function buildAuditEvent(selector: string, groupingLabels: readonly string[]) {
  return {
    ...buildEventRule(selector, groupingLabels, atcSecurityEvents.eventsMetric),
    acts: 'none',
    impact: 'An audit record of the gateway; nothing is at risk.',
    firstStep: 'None needed; read the security dashboard when you audit sign-ins.',
  } as const;
}

function buildEventRule(selector: string, groupingLabels: readonly string[], metric: string) {
  return {
    folder: 'security',
    query: `sum by (${groupingLabels.join(', ')}) ${toEventCount(`${metric}{${selector}}`, securityEventWindow)}`,
    threshold: { op: '>', value: 0 },
    for: '0m',
    eventCount: true,
    noData: 'ok',
    target: `each event the atc gateway logs, counted over ${securityEventWindow}`,
    logQuery,
    clears: `${securityEventWindow} pass with no such event.`,
  } as const;
}

// only the owner knows whether the attempt was theirs
function buildOwnerEvent(selector: string, groupingLabels: readonly string[]) {
  const event = buildEventRule(selector, groupingLabels, atcSecurityEvents.eventsMetric);

  return {
    ...event,
    query: `max_over_time((${event.query})[${ownerEventHold}:1m])`,
    clears: `${ownerEventHold} pass with no such event.`,
    acts: 'owner',
    impact: 'Someone may be trying to sign in to the atc gateway as the owner.',
    firstStep: 'Ask the owner whether the attempts were theirs.',
    ownerIf: 'Always: only the owner knows whether the attempts were theirs.',
  } as const;
}

// a gap in the event pipeline, which an agent fixes in cloud's Alloy config
function buildPipelineEvent(selector: string, groupingLabels: readonly string[], metric: string) {
  return {
    ...buildEventRule(selector, groupingLabels, metric),
    acts: 'agent',
    repo: 'zgeoff/cloud',
    dashboard: 'security / security / Suppressed and unrecognized lines',
  } as const;
}
