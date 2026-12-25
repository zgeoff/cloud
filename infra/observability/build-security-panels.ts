import { atcSecurityEvents } from './atc-security-events.ts';
import type { DashboardPanel } from './build-dashboard.ts';
import { securityEventWindow } from './security-event-window.ts';
import { toEventCount } from './to-event-count.ts';

const events = atcSecurityEvents.eventsMetric;

// The panels of the security dashboard: the atc gateway's sign-in audit events, which Alloy counts
// from the gateway's logs, each panel counting the events of the last 5 minutes. The security rules
// name these panels.
export function buildSecurityPanels(): readonly DashboardPanel[] {
  return [
    {
      title: 'Sign-in starts',
      type: 'timeseries',
      expr: `sum by (outcome) ${toEventCount(`${events}{kind="authorize_started"}`, securityEventWindow)}`,
      legend: '{{outcome}}',
      width: 12,
      height: 8,
    },
    {
      title: 'Owner sign-ins',
      type: 'timeseries',
      expr: `sum by (outcome, method) ${toEventCount(`${events}{kind="owner_auth"}`, securityEventWindow)}`,
      legend: '{{outcome}} by {{method}}',
      width: 12,
      height: 8,
    },
    {
      title: 'Consents',
      type: 'timeseries',
      expr: `sum by (outcome) ${toEventCount(`${events}{kind="consent"}`, securityEventWindow)}`,
      legend: '{{outcome}}',
      width: 12,
      height: 8,
    },
    {
      title: 'Invalid requests',
      type: 'timeseries',
      expr: `sum by (reason) ${toEventCount(`${events}{kind="authorize_invalid"}`, securityEventWindow)}`,
      legend: '{{reason}}',
      width: 12,
      height: 8,
    },
    {
      title: 'Token and request rejections',
      type: 'timeseries',
      expr: `sum by (kind, reason) ${toEventCount(`${events}{kind=~"token_exchange|bearer|bad_host|bad_origin", outcome="rejected"}`, securityEventWindow)}`,
      legend: '{{kind}}: {{reason}}',
      width: 12,
      height: 8,
    },
    {
      title: 'Suppressed and unrecognized lines',
      type: 'timeseries',
      expr: [
        `sum by (reason) ${toEventCount(atcSecurityEvents.suppressedMetric, securityEventWindow)}`,
        `or label_replace(sum ${toEventCount(`${events}{kind="other"}`, securityEventWindow)}, "reason", "unrecognized", "", "")`,
      ].join(' '),
      legend: '{{reason}}',
      width: 12,
      height: 8,
    },
  ];
}
