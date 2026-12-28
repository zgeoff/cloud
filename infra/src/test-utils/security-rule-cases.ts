import type { GrafanaRuleCase } from './types.ts';

const cloud = { acts: 'agent', repo: 'zgeoff/cloud' };

const ownerFailed =
  'loki_process_custom_atc_security_events_total{kind="owner_auth", outcome="failed", method="passkey", reason="assertion_failed", route="/login", instance="alloy-0"}';

const rateLimited =
  'loki_process_custom_atc_security_events_total{kind="authorize_started", outcome="rejected", reason="rate_limited", instance="alloy-0"}';

const alloyStart = { series: 'process_start_time_seconds{instance="alloy-0"}', values: '0x60' };

const ownerFailedSummary =
  '1 owner sign-in(s) to the atc gateway by passkey failed with assertion_failed in one 5m window of the last 35m';

const rateLimitedSummary =
  'The atc gateway refused 1 sign-in start(s) at its rate limit in one 5m window of the last 35m; the limit counts every client together, so no source is named';

const events = [
  {
    rule: 'ATCGatewaySignInStarted',
    selector: 'kind="authorize_started", outcome="accepted", route="/oauth2/authorize"',
    labels: { route: '/oauth2/authorize', acts: 'none' },
    summary: 'The atc gateway accepted 1 sign-in start(s) in the last 5m',
  },
  {
    rule: 'ATCGatewayOwnerSignedIn',
    selector: 'kind="owner_auth", outcome="succeeded", method="passkey", route="/login"',
    labels: { method: 'passkey', route: '/login', acts: 'none' },
    summary: 'The owner signed in to the atc gateway 1 time(s) by passkey in the last 5m',
  },
  {
    rule: 'ATCGatewayConsentAllowed',
    selector: 'kind="consent", outcome="allowed"',
    labels: { acts: 'none' },
    summary: 'The owner allowed 1 client consent(s) at the atc gateway in the last 5m',
  },
  {
    rule: 'ATCGatewayConsentDenied',
    selector: 'kind="consent", outcome="denied", reason="none_ticked"',
    labels: { reason: 'none_ticked', acts: 'none' },
    summary:
      'The owner denied 1 client consent(s) at the atc gateway, reason none_ticked, in the last 5m',
  },
  {
    rule: 'ATCGatewayInvalidSignInRequests',
    selector:
      'kind="authorize_invalid", outcome="rejected", reason="invalid_client", route="/oauth2/authorize"',
    labels: { reason: 'invalid_client', route: '/oauth2/authorize', acts: 'none' },
    summary:
      'The atc gateway rejected 1 invalid request(s), invalid_client on /oauth2/authorize, in the last 5m',
  },
  {
    rule: 'ATCGatewayUnrecognizedSecurityEvents',
    selector: 'kind="other"',
    labels: cloud,
    summary: '1 atc security line(s) did not match the event contract in the last 5m',
  },
];

// The promtool cases of the security rules, which count the atc gateway's events. Alloy makes each
// event's series at its first event.
export const securityRuleCases: readonly GrafanaRuleCase[] = [
  {
    rule: 'ATCGatewayOwnerAuthFailed',
    outcome: 'fires',
    behaviour: 'fires for the owner on a failed owner sign-in',
    series: [{ series: ownerFailed, values: '0x5 1x55' }, alloyStart],
    evalTime: '7m',
    alerts: [
      {
        labels: { method: 'passkey', reason: 'assertion_failed', route: '/login', acts: 'owner' },
        annotations: { summary: ownerFailedSummary },
      },
    ],
  },
  {
    rule: 'ATCGatewayOwnerAuthFailed',
    outcome: 'fires',
    behaviour: "keeps firing through the backup route's 30 minute wait after one failed sign-in",
    series: [{ series: ownerFailed, values: '0x5 1x55' }, alloyStart],
    evalTime: '38m',
    alerts: [
      {
        labels: { method: 'passkey', reason: 'assertion_failed', route: '/login', acts: 'owner' },
        annotations: { summary: ownerFailedSummary },
      },
    ],
  },
  {
    rule: 'ATCGatewayOwnerAuthFailed',
    outcome: 'clears',
    behaviour: 'clears 35 minutes after the last failed owner sign-in',
    series: [{ series: ownerFailed, values: '0x5 1x55' }, alloyStart],
    evalTime: '50m',
    alerts: [],
  },
  {
    rule: 'ATCGatewaySignInRateLimited',
    outcome: 'fires',
    behaviour: "keeps firing through the backup route's 30 minute wait after one refused start",
    series: [{ series: rateLimited, values: '0x5 1x55' }, alloyStart],
    evalTime: '38m',
    alerts: [
      {
        labels: { reason: 'rate_limited', acts: 'owner' },
        annotations: { summary: rateLimitedSummary },
      },
    ],
  },
  {
    rule: 'ATCGatewaySignInRateLimited',
    outcome: 'clears',
    behaviour: 'clears 35 minutes after the last refused start',
    series: [{ series: rateLimited, values: '0x5 1x55' }, alloyStart],
    evalTime: '50m',
    alerts: [],
  },
  ...events.flatMap((event): GrafanaRuleCase[] => {
    const series = [
      {
        series: `loki_process_custom_atc_security_events_total{${event.selector}, instance="alloy-0"}`,
        values: '0x5 1x20',
      },
      alloyStart,
    ];

    return [
      {
        rule: event.rule,
        outcome: 'fires',
        behaviour: 'fires in the 5 minutes after its event',
        series,
        evalTime: '7m',
        alerts: [{ labels: event.labels, annotations: { summary: event.summary } }],
      },
      {
        rule: event.rule,
        outcome: 'clears',
        behaviour: 'clears 5 minutes after its last event',
        series,
        evalTime: '15m',
        alerts: [],
      },
    ];
  }),
  {
    rule: 'ATCGatewaySecurityEventsSuppressed',
    outcome: 'fires',
    behaviour: "fires in the 5 minutes after atc's burst cap drops events",
    series: [
      {
        series:
          'loki_process_custom_atc_security_suppressed_events_total{kind="suppressed", reason="owner_auth", instance="alloy-0"}',
        values: '0x5 3x20',
      },
      alloyStart,
    ],
    evalTime: '7m',
    alerts: [
      {
        labels: { reason: 'owner_auth', ...cloud },
        annotations: { summary: "atc's burst cap dropped 3 owner_auth event(s) in the last 5m" },
      },
    ],
  },
  {
    rule: 'ATCGatewaySecurityEventsSuppressed',
    outcome: 'clears',
    behaviour: 'clears 5 minutes after the last dropped event',
    series: [
      {
        series:
          'loki_process_custom_atc_security_suppressed_events_total{kind="suppressed", reason="owner_auth", instance="alloy-0"}',
        values: '0x5 3x20',
      },
      alloyStart,
    ],
    evalTime: '15m',
    alerts: [],
  },
];
