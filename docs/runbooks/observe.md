# Observe geoff.cloud

Start with when the alert fired and the path the check tested. Confirm the failure from another
location before restarting a service. Get the owner's approval before changing Discord delivery,
posting a test alert, or revoking a Grafana Viewer token. See
[Health and alerts](../architecture/operations/health-and-alerts.md).

## Check alerts, metrics and logs in Grafana

1. In Grafana, compare Prometheus metrics with Loki logs over the same time range around the alert.
   Expect to identify the affected target and the first error near the change.
2. If the probe result is missing, check Prometheus Targets and the probe's logs. If Grafana is
   down, use the SSH port forward in [Test Alertmanager delivery](#test-alertmanager-delivery) with
   `9090` and `svc/prometheus-operated` to open Prometheus on loopback. If a host check has stopped
   reporting, check its timer and journal, then the node-exporter scrape. Wait for a fresh result
   before using the probe to assess the service.
3. If a fresh check fails, test the service from its own host or pod. If impd responds on loopback,
   trace the cluster's HTTPS path over the tailnet. If the atc daemon listens at the endpoint in the
   alert, check the host firewall and pod egress. Expect to find where the network path fails or
   reproduce the failure at the service. See [Network traffic](../architecture/network/traffic.md).
4. Repeat the original check after the fix. For an atc daemon, use a signed-in gateway client to
   call `atc_spawn_options_get` once the TCP probe passes. Expect `available: true` for the affected
   target. If the target stays unavailable, check the gateway logs for that daemon.
5. For `HostBehindLatestBuild`, check which build the host runs before scheduling a switch. For
   `part=system`, match the resolved `/run/current-system` path to
   `/var/lib/host-build-lag/switches`. For `part=imp`, check that impd reports a version. A missing
   record or version can trigger the alert. Compare the running build with the build from the latest
   successful push or scheduled `Main` run on `main`. If you confirm an old build, follow
   [Switch the host](./host-switches.md#prepare-and-switch). Expect the lag to return to zero on the
   next successful check.

6. For an alert on an NVMe drive or a ZFS pool, run `bun run ops:host -- 'zpool status'` and match
   the drive's serial number with `bun run ops:host -- 'lsblk -o NAME,SERIAL,PARTLABEL,PARTUUID'`,
   because `zpool status` names each half of a pool by its partition's ID. The services keep running
   on the other drive. For `NVMeHealthStale`, read `journalctl -u nvme-health` on the host: it names
   a drive that it can't read. To swap a drive, follow [Replace a drive](./replace-a-drive.md).

## Check the Cloudflare tunnel

1. For `CloudflaredNoConnections`, open **Networking > Tunnels** in Cloudflare and select
   `geoff-cloud`. From outside the cluster, run `curl -fsS https://files.geoff.cloud/healthz` and
   expect `ok`. If the route works but the connection metrics are missing, check the scrape in
   Prometheus Targets. If the tunnel is down, check the connector in `ingress`. If the tunnel is
   connected and the route fails, check the route and origin. See
   [Cloudflare tunnel troubleshooting](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/troubleshoot-tunnels/common-errors/).
2. For a public atc gateway alert, look in the `geoff-cloud-health-check` Worker logs for the latest
   `atc` state change at or before the alert. Widen the time range if needed. For `tunnel-down`,
   open `geoff-cloud-atc` in **Networking > Tunnels** and check the connector in `atc`. For
   `origin-down`, check the gateway pod. If the Worker reports `unreachable`, repeat the public
   request and check whether you get a connection error or an HTTP response.
3. After a gateway fix, request `https://atc.geoff.cloud/.well-known/oauth-protected-resource/mcp`
   from outside the cluster. Expect HTTP `200` and a return to `up` in the Worker logs if the Worker
   recorded a failure. See
   [Public gateway reachability](../architecture/operations/health-and-alerts.md#public-gateway-reachability).

## Change Discord delivery or credentials

1. Disabling Alertmanager delivery stops cluster notifications. Replacing the Alertmanager pod
   clears its silences. Get the owner's approval for the affected senders and destination before
   changing delivery or rotating credentials. See
   [Discord delivery](../architecture/operations/health-and-alerts.md#discord-delivery).
2. To enable Alertmanager delivery, set `geoff-cloud:discordAlerts` to `'true'` in
   `infra/Pulumi.prod.yaml`. To disable delivery, remove the key. Run `bun run ops:preview` with
   access to `cloud-deploy`. Expect changes to the Alertmanager config and webhook Secret. Land the
   change through a pull request. After the apply, expect Discord receivers if you enabled delivery
   and only the `null` receiver if you disabled it.
3. For a webhook or mention ID change, update the `alert-webhook` item in `cloud-deploy`. Follow
   [Apply by hand](./prod-apply.md#apply-by-hand). Expect a Worker change for a new webhook and an
   Alertmanager Secret change if Discord delivery is enabled. Keep the old webhook active while you
   verify the replacement.
4. For a webhook change,
   [update the host drift credentials](./prod-apply.md#set-up-host-drift-credentials) after the
   apply. Expect a clean check. Confirm delivery for each affected sender before revoking the old
   webhook with the owner's approval. Verify delivery from the Worker, release workflow and drift
   check with their next real alerts. The Alertmanager test covers only Alertmanager.

## Test Alertmanager delivery

1. The test posts a firing notification to Discord and can post a resolved notification. Get the
   owner's approval for both. Confirm that Alertmanager has Discord delivery enabled before you send
   the test alert.
2. With root SSH access over the tailnet, open Alertmanager on loopback. Expect `kubectl` to report
   that it is forwarding.

   ```sh
   ssh -o ExitOnForwardFailure=yes -L 127.0.0.1:9093:127.0.0.1:9093 root@geoffcloud \
     k3s kubectl -n observability port-forward svc/alertmanager-operated 9093
   ```

3. Send one warning in a separate notification group. Expect the warning in Alertmanager, then a
   Discord notification after the group wait.

   ```sh
   curl -fsS -H 'Content-Type: application/json' \
     --data '[{"labels":{"alertname":"ManualTestAlert","severity":"warning","namespace":"observe-smoke"},"annotations":{"summary":"Checking Discord delivery."}}]' \
     http://127.0.0.1:9093/api/v2/alerts
   ```

4. If you see the warning in Alertmanager and receive no Discord notification, check for a matching
   silence and read the Alertmanager pod logs for a delivery error. Expect the test alert to expire
   on its own. Close the SSH session after the test. See the
   [Alertmanager alerts API](https://prometheus.io/docs/alerting/latest/alerts_api/).

## Mint or rotate a Grafana Viewer token

Pulumi declares each Viewer service account, and you mint its token by hand and keep it only in its
1Password item. To rotate a token or replace a lost one, follow these steps.

| Account      | 1Password item                                      | Read by                                                              |
| ------------ | --------------------------------------------------- | -------------------------------------------------------------------- |
| `mcp-viewer` | `grafana-mcp` in `agents`, field `credential`       | the Grafana MCP client                                               |
| `stu-watch`  | `grafana-stu-watch` in `agents`, field `credential` | the six `alerts-grafana` checks of the stu watcher on the owner's PC |

Keep the key off every command line, log and message. The commands below take the key from your
paste through `read -rs`, or from 1Password through `op read`, and pass it on standard input or in
the environment.

1. Sign in to Grafana over the tailnet as an admin, at `http://geoffcloud:<port>`, where `<port>` is
   `k3s.grafanaNodePort` in `packages/topology/constants.json`. Expect the account in the service
   accounts list.
2. Add a token to the account, with no expiry or the expiry the owner approves. Copy the key when
   Grafana shows it, because Grafana shows it once.
3. In a shell signed in to 1Password with write access to the item's vault, set `vault` and `title`
   from the table. Store the key with the command that fits, then paste the key and press Enter.
   - For an item that doesn't exist yet, create it. Expect the command to print only the item's
     `op://<vault_id>/<item_id>/credential` reference, which holds no secret. Hand that reference to
     the reader.

     ```bash
     item() { jq -Rs --arg title "$1" '{title: $title, category: "API_CREDENTIAL", fields: [{id: "credential", label: "credential", type: "CONCEALED", value: rtrimstr("\n")}]}'; }
     set +x -o pipefail; read -rs key && printf '%s' "$key" | item "$title" | op item create --vault "$vault" --format=json - | jq -er 'if (.vault.id | type) == "string" and (.id | type) == "string" then "op://\(.vault.id)/\(.id)/credential" else error("op item create returned no ids") end'
     ```

   - For a rotation, write the key into the `credential` field of the existing item. The item keeps
     its id and its other fields, so the reference its reader holds stays the same. Expect no
     output. When the item has no field with the id `credential`, or more than one, `jq` stops with
     an error and the item stays as it was.

     ```bash
     set +x -o pipefail; read -rs key && op item get "$title" --vault "$vault" --format=json | KEY="$key" jq 'if ([.fields[] | select(.id == "credential")] | length) == 1 then (.fields[] | select(.id == "credential") | .value) = env.KEY else error("want one field with the id credential") end' | op item edit "$title" --vault "$vault" > /dev/null
     ```

4. In the same shell, set `ref` to the item's reference and `grafana` to the URL of step 1. Check
   that the item holds the new key, then check the token against both endpoints the stu watcher
   reads. Expect `stored`, then `200` twice.

   ```bash
   [ -n "$key" ] && [ "$(op read "$ref")" = "$key" ] && echo stored; unset key
   for path in /api/alertmanager/grafana/api/v2/alerts '/api/annotations?type=alert'; do
     op read "$ref" | sed 's/^/Authorization: Bearer /' | curl -q --noproxy '*' -fsS -o /dev/null -w '%{http_code}\n' -H @- "$grafana$path"
   done
   ```

5. Confirm that the reader works with the token. For `mcp-viewer`, reconnect the Grafana MCP client
   from the `grafana-mcp` item, and expect a Grafana query to succeed. For `stu-watch`, ask Stu to
   run its checks, and expect Stu to report that each of the six `alerts-grafana` checks reads the
   token and none holds a cannot-run fault.
6. A reader that still holds the old token stops at once when you delete it. After a rotation, when
   step 4 printed `stored` and `200` twice and step 5 passed, delete the old token from the account.
   Expect only the new token in the account's token list.
