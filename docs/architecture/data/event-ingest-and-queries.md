# Event ingest and queries

Pepys records GitHub deliveries, agent telemetry and boxxy facts in an append-only event log. For incoming requests, Pepys ingest verifies the sender or the signed body before it accepts facts. The Pepys host reads the log separately and builds the tables and links that queries use. A write can reach the log before a report can see it, and a report can have gaps when some of its sources have yet to supply evidence.

```mermaid
flowchart LR
    GitHub["GitHub"] -->|Webhook and recovery reads| Ingest["Pepys ingest"]
    Agents["Agents in imps"] -->|Brokered logs| Ingest
    Forwarder["Telemetry forwarder"] -->|Signed sender identity| Ingest
    Boxxy["boxxy"] -->|Signed outbox batches| Ingest
    Ingest --> Log["S2 event log in Garage"]
    Log --> Host["Pepys host"]
    Host --> Store["Consumer tables and links"]
    Store --> API["Pepys query API"]
    API -->|RPC| Boxxy
    API -->|MCP| Clients["Owner and service clients"]
```

A fact is a typed record with a stable ID, an entity it describes and a source time. A fact stream holds a record family's facts in order. A consumer turns facts into rows and links. The boxxy outbox is the queue of facts that boxxy keeps in its own database until it can send them.

See [traffic](../network/traffic.md) for how senders reach ingest and [identity and credentials](../network/identity-and-credentials.md) for how the broker and services prove caller identity.

## GitHub deliveries

Pepys exposes `/webhook/github` for GitHub and checks the signature on the bytes GitHub sent. Pepys requires the delivery header when parsing a webhook and derives the fact ID from the canonical body because GitHub signs the body. An unsupported event can succeed without a fact. Pepys refuses a live delivery that fails event validation.

The GitHub App recovery pull reads failed webhook deliveries while GitHub still has them and gives them the same fact IDs as live deliveries. It saves its position in the event log after the facts are stored, so an interrupted pull can repeat work from the saved position. The pull skips an oversized delivery so later recoverable deliveries can still advance the cursor.

The resync pull handles ambiguity in the current state of a pull request or release. Ingest can mark an object for a fresh read when a new live body ties the last stored body's source time or a cached body returns after a different one. The host can use that observation to settle a timestamp tie. Those marks live in ingest memory, so a restart can drop them. Keep a release's deletion tied to its deletion delivery because a GitHub API `404` can also mean the caller cannot see the release.

## Agent telemetry

For sessions with the telemetry profile, atc configures the agent's log exporter and adds `atc.session.id` to the resource attributes. The broker attaches the ingest bearer token and the imp identity proof required by `/v1/logs`. The tailnet path `/forwarded/v1/logs` instead verifies the forwarder's signed identity against a separate audience and issuer set. The forwarder keeps exports on disk, so it can retry an unacknowledged export after restarting. It keeps its place on authentication refusals and can park an export based on the response status.

Ingest stores the verified issuer and subject as the fact's origin. It takes the session from the export, preferring the atc resource attribute, then the record's atc attribute, then the agent's own session ID. Keep the session and origin together in the consumer rows because a sender can supply a session ID. Preserve telemetry fact IDs when retransmission or forwarding leaves the event's identifying fields intact.

For OpenTelemetry log exports, a response of `200` with `{}` can mean that logs were stored or that ingest ignored the export. Ingest drops individual log records it cannot assign to a supported agent, a session or a source time. Ingest acknowledges authenticated bodies within the size limit on `/v1/metrics` and `/v1/traces` without storing them. Ingest refuses log exports with an invalid envelope or over its limits.

## boxxy facts

boxxy commits work changes and their outbox facts in the same database transaction. The sender posts signed batches to `/boxxy/facts` and keeps the fact's ID on a retry, so a lost acknowledgement can leave an unsent row for a fact that Pepys already has. Preserve that ID when changing how boxxy groups facts into a batch.

A content refusal lets boxxy split the batch and park a failing fact, so other facts can still reach Pepys. A refusal of the sink itself blocks the sender because splitting cannot repair a bad credential or a log refusal. Timeouts and retryable failures leave the facts queued for another send. The Pepys work consumer rebuilds the affected item's attempts, session bindings and links to the pull requests those attempts produced. It can fold in a missing work fact when that fact arrives later. Pepys keeps runner pause and resume facts in a separate stream outside that consumer.

## Event log and consumer progress

Pepys ingest validates a batch before writing it. It appends to S2 streams through a single s2-lite server that stores the log in Garage object storage. Each append checks the stream tail, and ingest checks the intended offsets when an append loses its acknowledgement. A delivery can span several appends, so a failure can leave some of its facts stored. Treat `503` as a request to resend the same delivery. Keep retries safe with stable fact IDs. Ingest can skip an append for a body recently stored on the same route from the same sender. Copies can still reach the log after the cache expires or ingest restarts.

The Pepys host commits derived changes and the stream offset together, so a consumer resumes from the last committed position after a failure. Each consumer records a fact ID once per version. A consumer that rebuilds a scope, such as a boxxy item, can read that scope's facts and replace the rows and links it owns. The host allows one writer per consumer's current store and replays the log into a separate store when it builds a consumer version. Keep corrections in the source facts because a rebuild can replace the derived rows. See [backup and recovery](backup-and-recovery.md) for which state to recover.

## Query consumers

The query API runs beside the Pepys host and opens the current store of each consumer a query declares. A required consumer with no current version yields `SERVICE_UNAVAILABLE`. Consumers advance separately, so a successful query can still join rows at different points in the log. boxxy calls `/rpc` inside the cluster, and the tailnet API route also serves RPC. The public API exposes the same read operations through `/mcp` with a read-scoped bearer token. Keep `/rpc` off the public route because it relies on network reach for access control.

- `github_pull_request_delivery` connects a merge to a published release by repository and commit time, using merge and release creation times when commit facts are missing. To find a deployment, it follows a merged release-pin pull request into the repository that deployed to the requested environment. A deploy tag matching the repository, environment and any requested target takes precedence over deployment status, so changes to that evidence affect boxxy's stage times too.
- `telemetry_session_model_requests` filters by session, issuer and subject. That filter keeps another sender's requests out of the result even when it supplied the same session ID.
- `boxxy_cost_to_land` assigns usage to an attempt by session binding time and then checks the issuer and subject against that attempt's caller. Keep Claude Code's reported request cost separate from Codex turn cost, which covers usage reported without a price on individual requests. The report counts requests with no cost evidence, so a total can be a lower bound. The first merge of a linked pull request sets the landing time.
- `boxxy_stage_time` measures work time less sleep from settled attempts, excluding capacity refusals, and uses the same delivery SQL as the GitHub query to measure merge, release and deploy for linked pull requests. Those durations stay null when a start or end time is missing. The item can still have phase times before a pull request exists.

boxxy adds `behind` from its own outbox, including parked facts for the item. A zero count means boxxy sees no unsent facts for that item. Pepys can still be processing the log or waiting for GitHub or telemetry. boxxy returns `PEPYS_UNAVAILABLE` when the API fails, times out or returns a shape boxxy cannot read, so a failed read stays distinct from a report with missing evidence.
