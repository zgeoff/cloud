# Health and alerts

To find a failure, look at where the check runs and what it tests. A Cloudflare Worker can report a
failure on the public path to the atc gateway even when the host is down. While the cluster can
still report, use the host and k3s checks to find failing listeners, dependencies and background
jobs. The owner receives alerts in Discord and uses Grafana over the tailnet to match those alerts
to metrics and logs.

```mermaid
flowchart LR
    Public[Public atc gateway] --> Worker[Cloudflare Worker]
    Worker -->|With webhook| Discord[Discord]
    Probes[Cluster probes] --> Prometheus[Prometheus]
    Metrics[Host and workload metrics] --> Prometheus
    Logs[Pod logs and host journal] --> Alloy[Alloy]
    Alloy --> Loki[Loki]
    Alloy -->|Sign-in counters| Prometheus
    Prometheus --> Alertmanager[Alertmanager] --> Discord
    Prometheus --> Grafana[Grafana]
    Loki --> Grafana
    Deploy[Production release and scheduled drift check] --> Discord
```

A probe checks connection or request results from a fixed point. See
[Network traffic](../network/traffic.md) for the paths and access rules those requests exercise.

## Public gateway reachability

The Cloudflare Worker probes `/.well-known/oauth-protected-resource/mcp` because the public metadata
route reaches the gateway without a token. The Worker probes the gateway only in deployments that
include it. The Worker treats a redirect as the response and reads its HTTP status. HTTP `530`
counts as `tunnel-down`, `502` and `504` as `origin-down`, and fetch errors as `unreachable`. Other
responses, including `401` and `404`, count as `up`. Use the probe for public reachability. Check
sign-in, daemon connections and coding sessions separately.

The Worker keeps the last classification by target name in R2, Cloudflare's object store. Keep the
target name stable so the Worker can compare observations across runs. The Worker logs each change
in classification and posts it directly to Discord when Pulumi supplies `ALERT_WEBHOOK_URL` as the
Worker's `ALERT_URL` secret. The Worker saves the change before posting and ignores the webhook
response status. The saved classification prevents a repeat post for the same result even if Discord
never received the first one.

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

Nixie can answer HTTP `200` at `/health/ready` with a failed dependency or with failing conversation
turns. The cluster checks the report's top-level status separately from its advisory
`conversation_turns` part, so a ready status can coexist with a turns alert. Preserve the probes'
body matches when changing how the report is serialized. To switch the host, nixie must report ready
overall and for each reported readiness part and dependency. When the readiness check passes, the
switch script prints any failed advisory parts. See [Host switches](../deployment/host-switches.md)
for the readiness check after the activation.

## Metrics and missing reports

Prometheus reads metrics from cluster targets and host files through node exporter. Keep the impd
loopback result and timestamp together so Prometheus can distinguish an unhealthy response from an
old sample left by a stopped timer. The cluster's reachability rules can fire on failed or missing
probe results. If a result is missing, you can't tell whether the target is reachable because the
probe itself can be down. Prometheus fires `TargetDown` when scrapes of a target keep failing. For
the shared tunnel, Prometheus checks connections across replicas because one replica can still serve
traffic when another goes down.

A host timer reads each drive's own health log, because node exporter reports whether a ZFS pool is
online but not how worn a drive is. A dead drive leaves every service up on the other half of the
mirror, so the drive rules ask for a replacement and none of them is critical.

A backup that never runs reports no failure, so the host records when the nightly
[host state backup](../data/backup-and-recovery.md#host-state) last succeeded and Prometheus fires
on an old or missing time.

Keep rules for failures that readiness can hide. Nixie can keep serving its last good Git checkout
while its sync sidecar retries, so freshness rules look for recent successful fetches, including
fetches with no changes. Prometheus alerts separately on host build lag and a stale lag check. It
can alert on a recorded agent image build failure while the previous image stays in use. Container
memory kills can alert without a sustained crash loop. Require a memory or I/O stall alongside major
page faults before alerting because waking a guest can produce faults on its own. Measure memory use
without the reserved huge page pool, because the kernel counts the whole pool as used even when no
guest runs on it.

## Logs and sign-in events

Alloy ships pod logs and the host journal to Loki, so the owner can read impd and k3s messages
beside application logs in Grafana. Alloy saves read positions on the host across pod replacements.
If Alloy starts without a populated pod-log positions file, it skips existing pod-log history. When
Alloy discovers a new container, keep its first log lines so the owner can diagnose startup
failures. At startup, Alloy resets pod-log offsets beyond the end of a rotated file so it can read
the replacement from the start. It drops old pod lines and gateway lines beginning with
`atc-approval` before sending logs to Loki. Keep secrets out of SSH command lines because Tailscale
writes those lines to the journal that Alloy ships.

Alloy separately counts recent structured events from the atc gateway's standard error. Prometheus
reads those counters without querying Loki, so a failed log push need not stop sign-in alerts. Use
only known values for metric labels. Keep the counters for events the gateway suppressed and records
Alloy could not recognize so the owner knows when to expect gaps in the reported categories.
Preserve the first event of a new series and the first event after an Alloy restart when changing
the rules. Keep missing series from triggering alerts on their own because a series can be missing
when nobody signed in.

## Discord delivery

Production runs with `discordAlerts` enabled. To enable the flag for a cluster, supply Pulumi with
the webhook and a trimmed `ALERT_MENTION_USER_ID` that contains only digits. With the flag off,
Alertmanager discards alerts. With the flag on, Alertmanager routes ordinary firing and resolved
notifications plus a separate owner mention for critical firing alerts. Alertmanager groups sign-in
alerts by alert name and sends only firing notifications. Alertmanager discards `Watchdog` and
`InfoInhibitor`, so the owner gets no heartbeat for the cluster alert path. You lose silences and
notification state whenever the pod is replaced because Alertmanager keeps them in temporary pod
storage.

The production release workflow and the host's scheduled drift check post straight to Discord. The
release workflow links to the run and reports whether it held the apply, the release failed, or a
check job failed after a successful apply. The scheduled drift check distinguishes detected drift
from a failed check and points to the host journal for the run. Look for failed posts in the
workflow log or the host journal. If posting fails, the scheduled drift check keeps its own exit
status. The workflow and the scheduled check post independently of Alertmanager and its routing
flag. See [Pulumi applies](../deployment/pulumi-applies.md) for the guard and the checks behind
those outcomes.
