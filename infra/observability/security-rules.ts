import { atcSecurityEvents } from './atc-security-events.ts';
import { defineRule } from './define-rule.ts';
import type { WatchedRule } from './types.ts';

// how far back each rule counts events, and so how long an alert fires after its last event
const window = '5m';
const count = '{{ $value | printf "%.0f" }}';
const logQuery = '{namespace="atc"} |= "atc security"';

// The atc gateway's sign-in events, which Alloy counts from its logs. No rule watches for missing
// data, because no event is the normal state.
export const securityRules: readonly WatchedRule[] = [
  defineRule({
    name: 'ATCGatewaySignInStarted',
    ...buildAuditEvent('kind="authorize_started", outcome="accepted"', ['route']),
    summary: `The atc gateway accepted ${count} sign-in start(s) in the last ${window}`,
    dashboard: 'security / security / Sign-in starts',
  }),
  defineRule({
    name: 'ATCGatewayOwnerSignedIn',
    ...buildAuditEvent('kind="owner_auth", outcome="succeeded"', ['method', 'route']),
    summary: `The owner signed in to the atc gateway ${count} time(s) by {{ $labels.method }} in the last ${window}`,
    dashboard: 'security / security / Owner sign-ins',
  }),
  defineRule({
    name: 'ATCGatewayConsentAllowed',
    ...buildAuditEvent('kind="consent", outcome="allowed"', []),
    summary: `The owner allowed ${count} client consent(s) at the atc gateway in the last ${window}`,
    dashboard: 'security / security / Consents',
  }),
  defineRule({
    name: 'ATCGatewayConsentDenied',
    ...buildAuditEvent('kind="consent", outcome="denied"', ['reason']),
    summary: `The owner denied ${count} client consent(s) at the atc gateway, reason {{ $labels.reason }}, in the last ${window}`,
    dashboard: 'security / security / Consents',
  }),
  defineRule({
    name: 'ATCGatewayInvalidSignInRequests',
    ...buildAuditEvent('kind="authorize_invalid"', ['reason', 'route']),
    summary: `The atc gateway rejected ${count} invalid request(s), {{ $labels.reason }} on {{ $labels.route }}, in the last ${window}`,
    impact: 'Requests from the open internet that the gateway refused; a dashboard shows the rate.',
    dashboard: 'security / security / Invalid requests',
  }),
  defineRule({
    name: 'ATCGatewayOwnerAuthFailed',
    ...buildOwnerEvent('kind="owner_auth", outcome="failed"', ['method', 'reason', 'route']),
    summary: `${count} owner sign-in(s) to the atc gateway by {{ $labels.method }} failed with {{ $labels.reason }} in the last ${window}`,
    dashboard: 'security / security / Owner sign-ins',
  }),
  defineRule({
    name: 'ATCGatewaySignInRateLimited',
    ...buildOwnerEvent('kind="authorize_started", outcome="rejected"', ['reason']),
    summary: `The atc gateway refused ${count} sign-in start(s) at its rate limit in the last ${window}; the limit counts every client together, so no source is named`,
    dashboard: 'security / security / Sign-in starts',
  }),
  defineRule({
    name: 'ATCGatewaySecurityEventsSuppressed',
    ...buildPipelineEvent('kind="suppressed"', ['reason'], atcSecurityEvents.suppressedMetric),
    summary: `atc's burst cap dropped ${count} {{ $labels.reason }} event(s) in the last ${window}`,
    impact: 'The other sign-in alerts undercount the dropped events.',
    firstStep:
      "Read the gateway's logs for the burst of events, and check whether the cap or the source needs the fix.",
  }),
  defineRule({
    name: 'ATCGatewayUnrecognizedSecurityEvents',
    ...buildPipelineEvent('kind="other"', [], atcSecurityEvents.eventsMetric),
    summary: `${count} atc security line(s) did not match the event contract in the last ${window}`,
    impact: 'Alloy counted those lines without their fields, so the sign-in alerts miss them.',
    firstStep:
      "Compare the gateway's unmatched lines with atc's security-event contract, and update Alloy's parse to match.",
  }),
];

// an event only the record needs: it reaches nobody
function buildAuditEvent(selector: string, by: readonly string[]) {
  return {
    ...buildEventRule(selector, by, atcSecurityEvents.eventsMetric),
    acts: 'none',
    impact: 'An audit record of the gateway; nothing is at risk.',
    firstStep: 'None needed; read the security dashboard when you audit sign-ins.',
  } as const;
}

function buildEventRule(selector: string, by: readonly string[], metric: string) {
  const series = `${metric}{${selector}}`;
  const restarted = `changes(process_start_time_seconds[${window}]) > 0`;

  return {
    folder: 'security',

    // increase() sees no rise in a series Alloy makes at its first event, or restores at the same
    // value after a restart, so a series new in the window, or from an Alloy started in it, counts
    // whole.
    query: `sum by (${by.join(', ')}) ((${series} unless ${series} offset ${window}) or (${series} and on (instance) ${restarted}) or increase(${series}[${window}]))`,
    threshold: { op: '>', value: 0 },
    for: '0m',
    eventCount: true,
    noData: 'ok',
    target: `each event the atc gateway logs, counted over ${window}`,
    logQuery,
    clears: `${window} pass with no such event.`,
  } as const;
}

// only the owner knows whether the attempt was theirs
function buildOwnerEvent(selector: string, by: readonly string[]) {
  return {
    ...buildEventRule(selector, by, atcSecurityEvents.eventsMetric),
    acts: 'owner',
    impact: 'Someone may be trying to sign in to the atc gateway as the owner.',
    firstStep: 'Ask the owner whether the attempts were theirs.',
    ownerIf: 'Always: only the owner knows whether the attempts were theirs.',
  } as const;
}

// a gap in the event pipeline, which an agent fixes in cloud's Alloy config
function buildPipelineEvent(selector: string, by: readonly string[], metric: string) {
  return {
    ...buildEventRule(selector, by, metric),
    acts: 'agent',
    repo: 'zgeoff/cloud',
    dashboard: 'security / security / Suppressed and unrecognized lines',
  } as const;
}
