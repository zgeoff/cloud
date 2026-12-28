import { topology } from '@zgeoff/cloud-topology';
import type { ATCDaemonEndpoint } from '../inputs/index.ts';
import { defineRule } from './define-rule.ts';
import { toATCDaemonProbeTarget } from './to-atc-daemon-probe-target.ts';
import { toMissingAsZero } from './to-missing-as-zero.ts';
import type { AlertPathRule } from './types.ts';

// How long the PC's daemon must fail every probe before the backup channel takes over from the stu
// watcher. The window sits in the query because a rule's `for` may not pass 15 minutes.
const pcUnreachableWindow = '30m';

// The escalation to the owner's backup channel when Stu can't hear the alert path: one of the
// alert-path rules' conditions holds while the probe of the atc daemon on the PC, where the stu
// watcher runs, fails. Grafana keeps no alert state in Prometheus, so the rule reads each alert-path
// condition itself, and the watcher's agent-backstop check carries an agent alert that nobody holds.
// It leaves out Heartbeat, which always fires, and a rule that fires on its query's error, which
// this rule can't evaluate either.
export function buildAlertUnclaimedRule(
  alertPath: readonly AlertPathRule[],
  daemons: readonly ATCDaemonEndpoint[],
): AlertPathRule {
  const pc = daemons.find(
    (daemon) => daemon.address.split(':')[0] === topology.tailnet.nodes.homePC.address,
  );

  if (pc === undefined) {
    throw new Error(
      `no atc daemon is at the PC's address ${topology.tailnet.nodes.homePC.address}; AlertUnclaimed reads its probe, so list the PC's daemon in atcGateway.daemons`,
    );
  }

  const conditions = alertPath
    .filter((rule) => rule.name !== 'Heartbeat' && rule.queryFailure !== 'alerting')
    .map((rule) => `((${rule.query}) ${rule.threshold.op} ${rule.threshold.value})`);

  const pcProbe = toMissingAsZero(`probe_success{target="${toATCDaemonProbeTarget(pc.name)}"}`);
  const pcUnreachable = `max_over_time(${pcProbe}[${pcUnreachableWindow}:1m]) == 0`;

  return defineRule({
    name: 'AlertUnclaimed',
    folder: 'alert-path',
    query: `count(${conditions.join(' or ')}) and on () (${pcUnreachable})`,
    threshold: { op: '>', value: 0 },
    for: '5m',
    noData: 'ok',
    target: 'an alert path fault reaches Stu through the stu watcher on the PC',
    summary:
      "{{ $value }} alert path conditions hold while the PC's atc daemon is unreachable, so Stu can't hear of them",
    impact: 'Agent alerts may not reach boxxy, and nothing carries the fault to an agent.',
    firstStep:
      'Open Grafana over the tailnet, read the firing alert-path alerts, and wake the PC so the stu watcher reaches Stu.',
    dashboard: 'General / Path / Up',
    clears: "The alert path conditions end, or the PC's atc daemon answers.",
  });
}
