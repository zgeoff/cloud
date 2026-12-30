import { topology } from '@zgeoff/cloud-topology';
import invariant from 'tiny-invariant';
import type { ATCDaemonEndpoint } from '../inputs/index.ts';
import { defineRule } from './define-rule.ts';
import { toATCDaemonProbeTarget } from './to-atc-daemon-probe-target.ts';
import { toDurationSeconds } from './to-duration-seconds.ts';
import type { AlertPathRule } from './types.ts';

// the notification policy routes on this name, so the rule and its route share one copy
export const alertUnclaimedName = 'AlertUnclaimed';

// How long the PC's daemon must fail every probe before the backup channel takes over from the stu
// watcher. The window sits in the query because a rule's `for` may not pass 15 minutes.
const pcUnreachableWindow = '30m';

// Grafana keeps no alert state in Prometheus, so the rule reads each alert-path condition itself,
// leaving out Heartbeat, which always fires, and rules that fire on a query error it can't see.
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
    .map((rule) => `label_replace(${toFiringCondition(rule)}, "rule", "${rule.name}", "", "")`);

  // every raw probe sample in the window, then one series with no labels, so a probe that comes and
  // goes inside the window stays one series and a missing probe counts as a failed one
  const pcProbe = `probe_success{target="${toATCDaemonProbeTarget(pc.name)}"}`;
  const pcUnreachable = `(max(max_over_time(${pcProbe}[${pcUnreachableWindow}])) or vector(0)) == 0`;

  return defineRule({
    name: alertUnclaimedName,
    folder: 'alert-path',
    query: `count(${conditions.join(' or ')}) and on () (${pcUnreachable})`,
    threshold: { op: '>', value: 0 },

    // each condition already waits out its own rule's `for`
    for: '1m',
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

// The rule's condition once it has held for the rule's `for`, as Grafana would fire it. The
// subquery skips each minute a series had no sample, so the condition also needs a sample in every
// minute of the window: a series that appears already failing waits out the `for` too.
function toFiringCondition(rule: AlertPathRule): string {
  const condition = `(${rule.query}) ${rule.threshold.op}`;
  const forSeconds = toDurationSeconds(rule.for);

  invariant(forSeconds !== undefined, `rule ${rule.name} has a for of ${rule.for}`);

  if (forSeconds === 0) {
    return `(${condition} ${rule.threshold.value})`;
  }

  const held = `(${condition} bool ${rule.threshold.value})[${rule.for}:1m]`;

  return `((min_over_time(${held}) == 1) and (count_over_time(${held}) >= ${String(Math.ceil(forSeconds / 60))}))`;
}
