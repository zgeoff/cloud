# Observe geoff.cloud

Start with when the alert fired and the path the check tested. Confirm the failure from another
location before restarting a service. Get the owner's approval before changing Discord delivery,
posting a test alert, or revoking a Grafana service account token. See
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
   ssh -o ExitOnForwardFailure=yes -L 127.0.0.1:9093:127.0.0.1:9093 root@geoffcloud-ovh \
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

## Rotate or recover Grafana's MCP token

Grafana's MCP server runs in the cluster and reads Grafana with the token in
`op://cloud-deploy/grafana-mcp/credential`. Pulumi keeps the `mcp-viewer` service account, with the
Viewer role, and you mint its token by hand. An apply passes the token to the server. Mint a new
token when you rotate it, when it is lost, and after an apply replaces the service account, because
Grafana drops the old account's tokens.

1. Reserve a window for the manual apply and record the clean baseline from steps 1 and 2 of
   [Apply by hand](./prod-apply.md#apply-by-hand) before you change the vault, because the drift
   check reads the token from the vault. Expect zero changes at the deployed revision. When the
   vault item or its `credential` field is missing or empty, the drift check can't run, so do steps
   2 to 4 before you record the baseline. Then expect the token's Secret and the server's Deployment
   as the only changes.
2. Sign in to Grafana over the tailnet as an admin. Expect the `mcp-viewer` service account in the
   service accounts list.
3. Add a token to the `mcp-viewer` service account, with no expiry or the expiry the owner approves.
   Copy the key when Grafana shows it, because Grafana shows it once.
4. Store the key in the `credential` field of the `grafana-mcp` item in the `cloud-deploy` vault,
   and keep the item's other fields. Pipe the key on standard input so it never reaches a command
   line.
5. Resume [Apply by hand](./prod-apply.md#apply-by-hand) at the preview step, because a new value in
   1Password starts no release. Expect the preview to replace the `grafana-mcp-token` Secret and
   update the `grafana-mcp` Deployment, which starts a new pod. Expect a clean final drift check and
   a tag at the applied revision.
6. On home-pc, run a Grafana query from an agent that
   [connects to the server](#connect-an-agent-to-grafanas-mcp-server). Expect it to succeed. Then
   delete the old token from the service account.

## Connect an agent to Grafana's MCP server

Connect Claude Code and Codex on home-pc by URL. They need no Grafana token and no 1Password access.
The host admits home-pc alone to the server's port.

1. Find where each client's `grafana` MCP server is configured. When a dotfiles manager writes the
   client's config, make the next change in the manager's source and apply it, because the manager
   overwrites an edit to the config itself.
2. Replace the client's whole `grafana` entry, including any command that starts a local server. For
   Claude Code, set `{ "type": "http", "url": "http://geoffcloud-ovh:18089/mcp" }` under
   `mcpServers`. For Codex, set `url = "http://geoffcloud-ovh:18089/mcp"` under
   `[mcp_servers.grafana]`.
3. Start a new session in each client and run a Grafana query. Expect both to succeed, and
   `claude mcp get grafana` and `codex mcp get grafana` to show the URL.

## Mint, rotate or recover the stu watcher's Grafana token

The stu watcher's `alerts-grafana` checks read Grafana with the token in
`op://agents/grafana-stu-watch/credential`. Pulumi keeps the `stu-watch` service account, with the
Viewer role, and you mint its token by hand. Mint a token after the first apply creates the account,
when you rotate the token, and when the item or the token is lost.

1. Sign in to Grafana over the tailnet as an admin. Expect the `stu-watch` service account in the
   service accounts list.
2. Add a token to the `stu-watch` service account, with no expiry or the expiry the owner approves.
   Copy the key when Grafana shows it, because Grafana shows it once.
3. Pipe the key from your clipboard into the `grafana-stu-watch` item in the `agents` vault, so the
   key never reaches a command line. Replace `pbpaste` with your clipboard tool, such as `wl-paste`.
   Edit the item when it exists, so the watcher keeps its old token until the new one lands. Create
   it only when `op item get grafana-stu-watch --vault agents` finds no item. The commands write
   nothing when the clipboard tool fails or the clipboard is empty, so a failed paste leaves the
   item as it was:

   ```bash
   item() { jq -Rse --arg title "$1" 'rtrimstr("\n") | if . == "" then error("empty clipboard") else {title: $title, category: "API_CREDENTIAL", fields: [{id: "credential", label: "credential", type: "CONCEALED", value: .}]} end'; }
   template="$(set -o pipefail; pbpaste | item grafana-stu-watch)" && op item edit grafana-stu-watch --vault agents <<<"$template"
   template="$(set -o pipefail; pbpaste | item grafana-stu-watch)" && op item create --vault agents - <<<"$template"   # only when no item exists
   unset template
   ```

4. From the PC, read the alert list with the token. The header goes to curl on stdin. Replace
   `<grafana_url>` with Grafana's tailnet URL, from
   [`grafana-tailnet-url.ts`](../../infra/observability/grafana-tailnet-url.ts):

   ```bash
   (set -o pipefail
     op read --no-newline op://agents/grafana-stu-watch/credential |
       sed 's/^/Authorization: Bearer /' |
       curl -fsS -H @- <grafana_url>/api/alertmanager/grafana/api/v2/alerts |
       jq -se 'if length == 1 and (.[0] | type == "array" and all(.[]; type == "object" and (.labels | type) == "object" and (.fingerprint | type) == "string" and (.status.state | type) == "string")) then .[0] | length else error("not an alert list") end')
   ```

   Expect the number of alerts, and exit status 0. The command exits non-zero on a failed read, an
   HTTP error or a reply that isn't an alert list. Check that the stu watcher's next pass reads
   Grafana. Then delete the old token from the service account.
