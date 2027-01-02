# Health and alerts

To find a failure, look at where the check runs and what it tests. Use the host and k3s checks to
find failing listeners, dependencies and background jobs. Grafana evaluates every alert rule, and
the stu watcher on the PC reads the alerts it watches. The boxxy alert feed reads firing agent
alerts and hands them to hq's deployment. The owner uses Grafana over the tailnet to match alerts to
metrics and logs.

```mermaid
flowchart LR
    Probes[Cluster probes] --> Prometheus[Prometheus]
    Metrics[Host and workload metrics] --> Prometheus
    Textfile[Host outcomes as textfile metrics] --> Prometheus
    Logs[Pod logs and host journal] --> Alloy[Alloy]
    Alloy --> Loki[Loki]
    Alloy -->|Sign-in and poll counters| Prometheus
    Prometheus --> Grafana[Grafana]
    Loki --> Grafana
    Grafana --> Watcher[stu watcher]
    Grafana -->|agent alerts| Boxxy[boxxy alert feed]
    Grafana -->|owner alerts and AlertUnclaimed| Backup[Owner's backup Discord channel]
```

A probe checks connection or request results from a fixed point. See
[Network traffic](../network/traffic.md) for the paths and access rules those requests exercise.

## Host and cluster checks

The host timer asks impd, which manages the microVMs, for `/health` over loopback. The cluster
probes the HTTPS endpoint over the tailnet. Both require HTTP `200` and a JSON `ready` value of
`true`, and the tailnet probe verifies TLS. Keep both checks to spot a failed cluster HTTPS check
while impd reports ready locally. Keep the cluster probe's labels aligned with its egress allow rule
because a denied probe looks like a broken path.

Use the cluster's TCP probes to check whether the configured atc daemons accept connections on their
ports. A daemon can be unreachable even when the gateway passes its pod checks. Keep the public
hostname in the kubelet's `Host` header for `/healthz` and `/readyz`, because the gateway rejects a
foreign host even on those private health routes.

The cluster probes Nixie's availability and reported status separately. A successful HTTP response
can still report degraded health. A [host switch](../deployment/host-switches.md) requires a
successful health command and a ready status. An advisory failure alone can leave the service ready.

## Metrics and missing reports

Prometheus on OVH reads both servers through Node Exporter. It reaches the home server over the
tailnet. Check each server separately, because both have a pool named `rpool` and run the same
timers.

Keep the impd loopback result and timestamp together so Prometheus can distinguish an unhealthy
response from an old sample left by a stopped timer. The cluster's reachability rules can fire on
failed or missing probe results. If a result is missing, you can't tell whether the target is
reachable because the probe itself can be down. Grafana fires `TargetDown` when scrapes of a target
keep failing. For the shared tunnel, Prometheus checks connections across replicas because one
replica can still serve traffic when another goes down.

A host timer reads each drive's own health log, because node exporter reports whether a ZFS pool is
online but not how worn a drive is. A dead drive leaves every service up on the other half of the
mirror, so the drive rules ask for a replacement and none of them is critical.

Keep rules for failures that readiness can hide. Grafana alerts on host build lag and a stale lag
check. It can alert on a recorded agent image build failure while the previous image stays in use.
Container memory kills can alert without a sustained crash loop. Require a memory or I/O stall
alongside major page faults before alerting because waking a guest can produce faults on its own.
Measure memory use without the reserved huge page pool, because the kernel counts the whole pool as
used even when no guest runs on it.

## Logs and sign-in events

In Grafana, select the server on the host CPU and imp dashboards. To search one journal in Loki,
filter by `host="geoffcloud-home"` or `host="geoffcloud-ovh"`. Alloy on the home server sends its
journal through a tailnet relay to Alloy on OVH, which sends both journals and pod logs to Loki.
Alloy saves read positions on the host across pod replacements. If Alloy starts without a populated
pod-log positions file, it skips existing pod-log history. When Alloy discovers a new container,
keep its first log lines so the owner can diagnose startup failures. At startup, Alloy resets
pod-log offsets beyond the end of a rotated file so it can read the replacement from the start. It
drops old pod lines and gateway lines beginning with `atc-approval` before sending logs to Loki.
Keep secrets out of SSH command lines because Tailscale writes those lines to the journal that Alloy
ships.

Alloy separately counts recent structured events from the atc gateway's standard error. Prometheus
reads those counters without querying Loki, so a failed log push need not stop sign-in alerts. Use
only known values for metric labels. Keep the counters for events the gateway suppressed and records
Alloy could not recognize so the owner knows when to expect gaps in the reported categories.
Preserve the first event of a new series and the first event after an Alloy restart when changing
the rules. Keep missing series from triggering alerts on their own because a series can be missing
when nobody signed in.

## Host outcomes

The host writes each outcome below as a node-exporter textfile metric, and a Grafana rule fires on
it:

| Outcome                                   | Writer                                                          | Rules                                                           |
| ----------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------- |
| the scheduled drift check's result        | root's `ExecStopPost` of `drift-check.service`                  | `HostDriftCheckStale`, `HostDriftFound`, `HostDriftCheckFailed` |
| a failed or passed host switch            | `switch-geoffcloud-alert.service` and `host/activate-system.sh` | `HostSwitchFailed`                                              |
| the oldest commit that waits for an apply | `prod-behind-main.service`                                      | `ProdBehindMain`, `ProdBehindMainStale`                         |
| the agent image's newest and good commit  | `agent-image-build.service`                                     | `AgentImageStale`                                               |

The `Main` and `Host` runs post nothing. A held apply or switch fails its job, and the failed run
joins the red-main break of its workflow: red-main files one item when the workflow starts failing
on `main`, and none while that item is open. See [Pulumi applies](../deployment/pulumi-applies.md)
for the guard behind a held apply.

## Where alerts go

Grafana's notification policy sends only these alerts to the owner's backup Discord channel:

- an alert that an `owner` rule fires, once it has fired for the owner route's group wait. Grafana
  checks no claim by the stu watcher: an owner alert that still fires after the wait posts, even
  when the watcher already passed it on. Each owner rule counts events in one event window and keeps
  firing for the group wait plus that window, so one event still reaches the channel;
- `AlertUnclaimed`, at once.

Every other alert stops at the muted last policy, which delivers nothing. The stu watcher reads only
the alerts its [checks](../../design/observability-rework/alerting.md#the-stu-watcher) name, so an
alert with `acts="none"` shows only in Grafana.

`AlertUnclaimed` fires when an alert-path condition holds while the PC's atc daemon, where the
watcher runs, has failed every probe across the rule's window. Grafana keeps no alert state in
Prometheus, so the rule reads each alert-path condition itself, and counts a condition only once it
has held at every minute of its own rule's `for`. A series that first appears already failing waits
out that `for` too. The rule leaves out `Heartbeat`, which always fires, and the rules that fire on
a failed query, such as `PrometheusUnreachable`, so a Prometheus outage never reaches the backup
channel through it. Once a condition counts and the probe window has passed, the rule still waits
out its own `for` before it fires.

`AlertFeedStale` watches Alloy's counter of successful Grafana reads from boxxy's stderr logs. A
missing counter counts as no poll, and the rule waits for polls to resume across a restart or
reload. For an agent alert that outlives its boxxy work, the stu watcher's backstop still checks
Grafana directly.
