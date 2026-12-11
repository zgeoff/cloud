# Health and alerts

The owner learns about failures from where a check runs and what it asks for. A Cloudflare Worker can report a failure on the public path to the atc gateway even when the VM is down. While the cluster can still report, checks on the host and in k3s show which listeners, dependencies and background jobs are failing. The owner receives alerts in Discord and uses Grafana over the tailnet to match those alerts to metrics and logs.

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

A probe checks connection or request results from a fixed point. [Network traffic](../network/traffic.md) traces the paths and access rules that those requests exercise.

## Public gateway reachability

The Cloudflare Worker probes `/.well-known/oauth-protected-resource/mcp` because the public metadata route reaches the gateway without a token. When the deployment omits the gateway, the Worker has nothing to probe. It reads the original HTTP status without following redirects. HTTP `530` counts as `tunnel-down`, `502` and `504` as `origin-down`, and fetch errors as `unreachable`. Other responses, including `401` and `404`, count as `up`. The owner can see a public path failure even when the host is down. The probe leaves sign-in, daemon connections and coding sessions untested.

The Worker keeps the last classification by target name in R2, Cloudflare's object store. Keep the target name stable so the Worker can compare observations across runs. It logs classifications that differ from the stored value and posts them directly when Pulumi supplies `ALERT_WEBHOOK_URL` as the Worker's `ALERT_URL` secret. It saves the change before posting and does not check the webhook response status, so a matching classification stays quiet even after a failed post.

## Host and cluster checks

The host timer asks impd, which manages the microVMs, for `/health` over loopback. The cluster probes the HTTPS endpoint over the tailnet. Both require HTTP `200` and a JSON `ready` value of `true`, and the tailnet probe verifies TLS. Keep both checks so the owner can tell when impd reports ready locally but the cluster's HTTPS check fails. Keep the cluster probe's labels aligned with its egress allow rule, because a denied probe looks like a broken path.

The cluster uses TCP probes for the configured atc daemons, so success shows that a daemon's port accepts connections. A gateway that passes its own pod checks can still have an unreachable daemon. Keep the public hostname in the kubelet's `Host` header for `/healthz` and `/readyz`, because the gateway rejects a foreign host even on those private health routes.

Nixie can answer HTTP `200` at `/health/ready` with a failed dependency or with failing conversation turns. The cluster checks the report's top-level status separately from its advisory `conversation_turns` part, so a ready status can coexist with a turns alert. Preserve the probes' body matches when changing how the report is serialized. The host switch requires ready status and ready results for reported readiness parts and dependencies. On success, it prints failed advisory parts. [Host switches](../deployment/host-switches.md) explains the activation gate.

## Metrics and missing reports

Prometheus reads metrics from cluster targets and host files through node exporter. Keep the impd loopback result and timestamp together so Prometheus can distinguish an unhealthy response from an old sample left by a stopped timer. The cluster's reachability rules can fire on failed or missing probe results. A missing result leaves reachability unknown because the probe itself can be down. `TargetDown` fires for targets whose scrapes keep failing, while the shared tunnel rule checks connections across its replicas because one can still serve traffic when another goes down.

Keep rules for failures that readiness can hide. Nixie and boxxy can keep serving their last good Git checkouts while their sync sidecars retry, so freshness rules look for recent successful fetches, including fetches with no changes. Host build lag and a stale lag check have separate alerts, and a recorded agent image build failure can alert while the previous image stays in use. Container memory kills can alert without a sustained crash loop. Major page faults need an accompanying memory or I/O stall to alert because a guest wake can produce faults on its own.

## Logs and sign-in events

Alloy ships pod logs and the host journal to Loki, so the owner can read impd and k3s messages beside application logs in Grafana. Alloy saves read positions on the host across pod replacements. On startup without a populated pod-log positions file, Alloy skips existing pod-log history. Keep that startup rule separate from discovery of a new container, whose first lines the owner needs for diagnosing startup failures. At startup, Alloy resets pod-log offsets beyond the end of a rotated file so it can read the replacement from the start. It drops old pod lines and gateway lines beginning with `atc-approval` before sending logs to Loki. Keep secrets out of SSH command lines because Tailscale writes those lines to the journal that Alloy ships.

Alloy separately counts recent structured events from the atc gateway's standard error. Prometheus reads those counters without querying Loki, so a failed log push need not stop sign-in alerts. Keep metric labels limited to known values and retain the counters for events the gateway suppressed and records Alloy could not recognize. These counters tell the owner when to expect gaps in the reported categories. Preserve the first event of a new series and the first event after an Alloy restart when changing the rules. A missing series can mean that nobody signed in, so absence by itself stays quiet.

## Discord delivery

Production enables `discordAlerts`. With the flag on for a cluster, Pulumi requires the webhook and a trimmed `ALERT_MENTION_USER_ID` made of digits. With the flag off, Alertmanager discards alerts. With the flag on, Alertmanager routes ordinary firing and resolved notifications plus a separate owner mention for critical firing alerts. Alertmanager groups sign-in alerts by alert name and sends firing notifications only. Alertmanager discards `Watchdog` and `InfoInhibitor`, so the owner gets no heartbeat for the cluster alert path. Pod replacement clears silences and notification state because Alertmanager uses temporary pod storage.

The production release workflow and the host's scheduled drift check post straight to Discord. The release workflow distinguishes a held apply, a failed release and a failed check job after a successful apply, and includes the run link. The scheduled drift check distinguishes detected drift from a failed check and points to the host journal for the run. A failed post appears in the workflow log or host journal. The host check keeps the check's own exit status if posting fails. These messages bypass Alertmanager and its routing flag. [Pulumi applies](../deployment/pulumi-applies.md) explains the checks and guards behind those outcomes.
