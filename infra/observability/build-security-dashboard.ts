import { atcSecurityEvents } from './atc-security-events.ts';
import { buildDashboard } from './build-dashboard.ts';

const events = atcSecurityEvents.eventsMetric;

// The atc gateway's sign-in audit events, which Alloy counts from the gateway's logs. The security
// rules name these panels.
export function buildSecurityDashboard(): Record<string, unknown> {
  return buildDashboard('security', 'prometheus', [
    {
      title: 'Sign-in starts',
      type: 'timeseries',
      expr: `sum by (outcome) (increase(${events}{kind="authorize_started"}[5m]))`,
      legend: '{{outcome}}',
      width: 12,
      height: 8,
    },
    {
      title: 'Owner sign-ins',
      type: 'timeseries',
      expr: `sum by (outcome, method) (increase(${events}{kind="owner_auth"}[5m]))`,
      legend: '{{outcome}} by {{method}}',
      width: 12,
      height: 8,
    },
    {
      title: 'Consents',
      type: 'timeseries',
      expr: `sum by (outcome) (increase(${events}{kind="consent"}[5m]))`,
      legend: '{{outcome}}',
      width: 12,
      height: 8,
    },
    {
      title: 'Invalid requests',
      type: 'timeseries',
      expr: `sum by (reason) (increase(${events}{kind="authorize_invalid"}[5m]))`,
      legend: '{{reason}}',
      width: 12,
      height: 8,
    },
    {
      title: 'Token and request rejections',
      type: 'timeseries',
      expr: `sum by (kind, reason) (increase(${events}{kind=~"token_exchange|bearer|bad_host|bad_origin", outcome="rejected"}[5m]))`,
      legend: '{{kind}}: {{reason}}',
      width: 12,
      height: 8,
    },
    {
      title: 'Suppressed and unrecognized lines',
      type: 'timeseries',
      expr: [
        `sum by (reason) (increase(${atcSecurityEvents.suppressedMetric}[5m]))`,
        `or label_replace(sum(increase(${events}{kind="other"}[5m])), "reason", "unrecognized", "", "")`,
      ].join(' '),
      legend: '{{reason}}',
      width: 12,
      height: 8,
    },
  ]);
}
