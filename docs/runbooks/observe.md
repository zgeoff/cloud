# Observe geoff.cloud

When you get an alert, note its name and when it fired. For a routine check, start in Grafana.
Use the same time range for Prometheus metrics and Loki logs. When a probe stops reporting, check
the probe before you assume its target is down. See
[Health and alerts](../architecture/operations/health-and-alerts.md) for what each check covers.

## Check alerts, metrics and logs in Grafana

1. From the tailnet, open [Grafana](http://geoffcloud:30300). Sign in as `admin` with the
   `grafanaAdminPassword` secret output from the `prod` Pulumi stack.
2. In Explore, set the time range around the alert. Select **Prometheus** and run
   `ALERTS{alertstate="firing"}` to see the alerts firing in that range. Run `up == 0` to find
   targets that Prometheus is discovering but cannot scrape.
3. Select **Loki** and find the query for the affected service. Replace any placeholders with
   the unit or pod you want to inspect. Run the query and read the lines around the time the alert
   fired to find the first error.

   | Logs        | LogQL                                            |
   | ----------- | ------------------------------------------------ |
   | impd        | `{job="journal", unit="imp-host.service"}`       |
   | A host unit | `{job="journal", unit="<unit>.service"}`         |
   | A pod       | `{namespace="<namespace>", pod="<pod>"}`         |
   | cloudflared | `{namespace="ingress", container="cloudflared"}` |

   To narrow the impd logs, append `|~ "(?i)error|fail|warning"` to its query.

## Open Prometheus or Alertmanager directly

1. Run the SSH command for the service you need. Keep that session open while you use the service.

   ```sh
   ssh -o ExitOnForwardFailure=yes -L 9090:localhost:9090 root@geoffcloud \
     k3s kubectl -n observability port-forward svc/prometheus-operated 9090
   ssh -o ExitOnForwardFailure=yes -L 9093:localhost:9093 root@geoffcloud \
     k3s kubectl -n observability port-forward svc/alertmanager-operated 9093
   ```

2. Once `kubectl` reports that it is forwarding, open [Prometheus](http://localhost:9090) to inspect
   targets or [Alertmanager](http://localhost:9093) to inspect alerts and silences.

## Check the shared tunnel when `CloudflaredNoConnections` fires

1. In the Cloudflare dashboard, open **Networking > Tunnels** and check the status of the
   shared tunnel, `geoff-cloud`. The Worker checks the gateway's dedicated
   `geoff-cloud-atc` tunnel.
   [Cloudflare tunnel status](https://developers.cloudflare.com/tunnel/observability/)
2. Check a public route on the shared tunnel from outside the cluster.

   ```sh
   curl -sS -i https://files.geoff.cloud/healthz
   ```

   Expect HTTP `200` and `ok` if the request reaches the files service. If Cloudflare reports error
   `1033` and the tunnel shows **Down**, check the connector. If the tunnel is connected but only
   the files request fails, check the origin and the route.
   [Cloudflare tunnel troubleshooting](https://developers.cloudflare.com/tunnel/troubleshooting/)

3. In Prometheus, run `sum(cloudflared_tunnel_ha_connections)` and
   `up{namespace="ingress", pod=~"cloudflared-.*"}`. If the public route works and the series is
   missing or the scrapes are failing, read the error on Prometheus's Targets page.
4. Run `ssh root@geoffcloud k3s kubectl -n ingress get pods` and read the cloudflared logs in Loki.
   After the fix, expect the public route to answer and Prometheus to report at least one
   connection.

## Check a public atc gateway alert

1. Find the last `atc` state change at or before the alert in Cloudflare's
   `geoff-cloud-health-check` Worker logs. The Worker logs probe results only when their state
   changes. If you find no `atc` entry, extend the time range to include earlier logs.
   [Workers Observability](https://developers.cloudflare.com/workers/observability/query-builder/)
2. Compare the recorded state with a fresh request from outside the cluster.

   ```sh
   curl -sS -o /dev/null -w '%{http_code}\n' \
     https://atc.geoff.cloud/.well-known/oauth-protected-resource/mcp
   ```

3. For `tunnel-down`, check `geoff-cloud-atc` in the Cloudflare dashboard. Search the connector logs
   in Loki with `{namespace="atc", container="cloudflared"}`. For `origin-down`, check the gateway
   pod and its logs. After the fix, expect the metadata request to return HTTP `200` and the Worker
   to record a return to `up`. See
   [Health and alerts](../architecture/operations/health-and-alerts.md#public-gateway-reachability)
   for how the Worker classifies responses.

## Investigate `ATCDaemonUnreachable`

1. Take the address from the alert summary. Query
   `probe_success{target="atc-daemon"}` for geoffcloud. For another daemon, use `atc-daemon-<name>`
   as the target. A sample of `0` means the cluster TCP probe failed. For a missing series, check
   the probe's scrape target in Prometheus and run
   `ssh root@geoffcloud k3s kubectl -n observability get pods -l app=atc-daemon-probe`. Once the
   probe reports again, use its result to continue.
2. Check the daemon on its own host. For geoffcloud, run these commands and compare the listening
   address and port with the endpoint in the alert.

   ```sh
   ssh root@geoffcloud systemctl status atc-daemon
   ssh root@geoffcloud ss -tlnp
   ```

   If the service is down, read its journal. If the listening address or port differs from the
   alert endpoint, check the daemon's entry under `atcGateway.daemons` in `infra/Pulumi.prod.yaml`.

3. If the geoffcloud daemon listens at the expected address, run
   `ssh root@geoffcloud nft list table inet cloud_host`. Check that the host firewall allows pod
   traffic from `10.42.0.0/16` on `cni0` to TCP port `8415`. If the listener matches the alert and
   the firewall allows this traffic, check the probe and gateway egress rules for the destination.
   See
   [Network traffic](../architecture/network/traffic.md).
4. After the probe reports `1`, call `atc_spawn_options_get` from a signed-in gateway client and
   check that the daemon's target is available to the gateway. If the TCP probe passes and the
   target stays unavailable, check the gateway pod logs for that daemon.

## Check impd and host build alerts

1. For `ImpdLocalHealthDown`, query `impd_local_health_status_code` for the loopback HTTP result. A
   value of `0` means the probe got no HTTP response. Check
   `ssh root@geoffcloud systemctl status imp-host` and read the impd logs in Loki. Expect
   `impd_local_health_up` to return to `1` once the probe gets HTTP `200` with `ready: true` from impd.
2. For `ImpdLocalHealthStale`, check `ssh root@geoffcloud systemctl status impd-local-health.timer`
   and read the `impd-local-health.service` journal if the result is old. Check the node-exporter
   target in Prometheus if the series is missing. Expect
   `impd_local_health_last_check_timestamp_seconds` to advance again. If the loopback check passes
   and `ImpHealthUnreachable` fires, check the cluster probe for `imp-health` and its HTTPS path
   over the tailnet.
3. For `HostBehindLatestBuild`, read the alert's `part` label. For `system`, run
   `ssh root@geoffcloud readlink -f /run/current-system`. Look for that store path in
   `/var/lib/host-build-lag/switches` on the host. You can get the alert even on a current build
   if the record is missing. For `imp`, run
   `ssh root@geoffcloud podman exec -e HOME=/root imp-host impz info`. Compare the version with the
   pin from the latest successful build on `main`. If you get no version from impd, check
   `imp-host` first. To catch up, follow [Switch the host](./workflows.md#switch-the-host) and, for
   an imp change,
   [Upgrade imp](./workflows.md#upgrade-imp). Expect `host_build_lag_seconds` to return to zero for
   the affected part after the next successful check of the updated host.
4. For `HostBuildLagStale`, check `ssh root@geoffcloud systemctl status host-build-lag.timer` and
   `ssh root@geoffcloud journalctl -u host-build-lag.service`. Look for failed GitHub API requests,
   including rate limits. If the service reports success and the series is missing, check the
   node-exporter target. Expect `host_build_lag_last_check_timestamp_seconds` to advance when the
   check runs and Prometheus can scrape it.
5. For `AgentImageBuildFailed`, follow
   [the agent image recovery steps](./agent-image.md#agentimagebuildfailed). Confirm that the
   `agent` alias points to the intended image after the retry.

## Turn Alertmanager's Discord delivery on or off

1. Get the owner's approval before changing delivery. Set `geoff-cloud:discordAlerts` to `'true'` in
   `infra/Pulumi.prod.yaml` to enable Discord delivery. Remove the key to disable delivery.
   The external health check, production release workflow and scheduled drift check use their own
   Discord delivery paths. See
   [Discord delivery](../architecture/operations/health-and-alerts.md#discord-delivery).
2. Run `bun run ops:preview` from the repo root. Look for the Alertmanager configuration change and
   the creation or deletion of `observability/alertmanager-discord`. If the preview or release
   cannot resolve the webhook or mention ID, check the `alert-webhook` item in `cloud` for local
   preview and in `cloud-deploy` for the release.
3. Land the config change through a pull request. Check the release result. The guard holds a
   replacement of Alertmanager's fixed-name config Secret or deletion of the webhook Secret. Follow
   the [held release procedure](./prod-apply.md#answer-a-held-run) if the guard holds the plan.
   After the apply, check Alertmanager's status page. Expect the Discord receivers when enabled and
   the null receiver when disabled.

## Test Alertmanager's Discord delivery

1. Get the owner's approval before posting a test alert to Discord. Confirm that Discord delivery is
   enabled, then open Alertmanager through the
   [SSH port forward](#open-prometheus-or-alertmanager-directly).
2. Post one warning with these labels to put the test in its own notification group.

   ```sh
   curl -fsS -H 'Content-Type: application/json' \
     --data '[{"labels":{"alertname":"ManualTestAlert","severity":"warning","namespace":"observe-smoke"},"annotations":{"summary":"Checking Discord delivery."}}]' \
     http://localhost:9093/api/v2/alerts
   ```

3. Find the alert in Alertmanager, then look for `[FIRING:1] ManualTestAlert in observe-smoke` in
   Discord after the group wait. If you see the alert in Alertmanager and get no message in Discord,
   check for a silence and read the Alertmanager pod logs for a delivery error. See the
   [Alertmanager alerts API](https://prometheus.io/docs/alerting/latest/alerts_api/) for how a
   one-shot test expires.
