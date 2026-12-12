# Event ingest and queries

Pepys records GitHub deliveries, agent telemetry and boxxy facts in an append-only event log. Pepys
ingest verifies the sender or signed body of a request and fetches failed webhook deliveries from
the GitHub API. The Pepys host reads the log separately and builds the tables and links that queries
use. A query can miss a write that has reached the log if the host has yet to process it. Reports
can also have gaps when a source has yet to send evidence.

```mermaid
flowchart LR
    GitHub["GitHub"] -->|Webhook and recovery reads| Ingest["Pepys ingest"]
    Agents["Agents in imps"] -->|Brokered logs| Ingest
    Forwarder["Telemetry forwarder"] -->|Signed sender identity| Ingest
    Boxxy["first boxxy server"] -->|Signed outbox batches| Ingest
    Ingest --> Log["S2 event log in Garage"]
    Log --> Host["Pepys host"]
    Host --> Store["Consumer tables and links"]
    Store --> API["Pepys query API"]
    API -->|RPC| Boxxy
    API -->|MCP| Clients["Owner and service clients"]
```

A fact is a typed record with a stable ID, the entity it describes and a source time. A fact stream
holds the facts for one family of records in order. A consumer turns facts into rows and links. The
first boxxy server queues facts in the outbox in its own database until it can send them.

See [traffic](../network/traffic.md) for how senders reach ingest and
[identity and credentials](../network/identity-and-credentials.md) for how the broker and services
prove caller identity.

## GitHub deliveries

Pepys exposes `/webhook/github` for GitHub and checks the signature on the bytes GitHub sent. Pepys
requires the delivery header when parsing a webhook and derives the fact ID from the canonical body
because GitHub signs the body. Pepys can accept an unsupported event without recording a fact. Pepys
refuses a live delivery that fails event validation.

The GitHub App recovery pull reads failed webhook deliveries while GitHub still has them and uses
the same fact IDs as for live deliveries. It saves its position in the event log after it stores the
facts, so it can repeat work from the saved position after an interruption. It skips oversized
deliveries so it can save its progress as it recovers later deliveries.

When deliveries leave the state of a pull request or release unclear, the resync pull checks its
current state. Ingest can mark a pull request or release for a fresh read when a live delivery has
the same source time as the last stored body. It can also mark one when a cached body arrives again
after a different body. The host can use the fresh observation to settle a timestamp tie. Ingest
keeps the marks in memory, so it can lose them on restart. Keep a release's deletion tied to its
deletion delivery because a GitHub API `404` can also mean the caller cannot see the release.

## Agent telemetry

For sessions with the telemetry profile, atc configures the agent's log exporter and adds
`atc.session.id` to the resource attributes. The broker attaches the ingest bearer token and the imp
identity proof required by `/v1/logs`. On the tailnet path `/forwarded/v1/logs`, ingest verifies the
forwarder's signed identity against a separate audience and issuer set. The forwarder keeps exports
on disk, so it can retry an unacknowledged export after restarting. It keeps its place when ingest
refuses authentication and can park an export based on the response status.

Ingest stores the verified issuer and subject as the fact's origin. It takes the session ID from the
first available source in this order. It checks the atc resource attribute, then the record's atc
attribute, then the agent's own session ID. Keep the session and origin together in the consumer
rows because a sender can supply a session ID. Preserve telemetry fact IDs when retransmission or
forwarding leaves the event's identifying fields intact.

For OpenTelemetry log exports, a response of `200` with `{}` can mean that logs were stored or that
ingest ignored the export. Ingest drops individual log records it cannot assign to a supported
agent, a session or a source time. Ingest acknowledges authenticated bodies within the size limit on
`/v1/metrics` and `/v1/traces` without storing them. Ingest refuses log exports with an invalid
envelope or over its limits.

## boxxy facts

Pepys still serves the first boxxy server's facts route, `/boxxy/facts`, and its boxxy queries.
Everything in this section and in those queries applies only to that first server. The boxxy server
that this repo runs sends no facts and calls no Pepys `/rpc`.

The first server commits work changes and their outbox facts in the same database transaction. Its
sender posts signed batches to `/boxxy/facts` and reuses the fact ID on a retry. If the server loses
an acknowledgement, it can still have an unsent row for a fact Pepys has stored. Preserve the fact
ID when changing how a sender groups facts into a batch.

When Pepys refuses the batch contents, the first server can split the batch and park a failing fact
so it can send the other facts. The sender cannot proceed when the destination refuses writes
because splitting cannot fix a bad credential or a refusal from the log. After a timeout or
retryable failure, the first server keeps the facts queued for another send. The Pepys work consumer
rebuilds the affected item's attempts, session bindings and links to the pull requests those
attempts produced. It can include a missing work fact when that fact arrives later. Pepys keeps
runner pause and resume facts in a separate stream that the work consumer does not read.

## Event log and consumer progress

Pepys ingest validates a batch before writing it. It appends to S2 streams through a single s2-lite
server that stores the log in Garage object storage. Pepys checks the stream tail on each append. If
ingest loses the acknowledgement, it checks the intended offsets. A delivery can span several
appends, so a failure can leave some of its facts stored. Treat `503` as a request to resend the
same delivery. Keep retries safe with stable fact IDs. Ingest can skip an append if it recently
stored the same body on the same route from the same sender. Copies can still reach the log after
the cache expires or ingest restarts.

The Pepys host commits derived changes and the stream offset together, so a consumer resumes from
the last committed position after a failure. Each consumer records a fact ID once per version. A
consumer that rebuilds a scope, such as a boxxy item, can read that scope's facts and replace the
rows and links it owns. The host allows one writer per consumer's current store and replays the log
into a separate store when it builds a consumer version. Keep corrections in the source facts
because a rebuild can replace the derived rows. See [backup and recovery](backup-and-recovery.md)
for which state to recover.

## Query consumers

The query API runs beside the Pepys host and opens the current store of each consumer a query
declares. The API returns `SERVICE_UNAVAILABLE` if a required consumer has no current version.
Consumers advance separately, so a successful query can still join rows at different points in the
log. The tailnet API route serves RPC. The public API exposes the same read operations through
`/mcp` with a read-scoped bearer token. Keep `/rpc` off the public route because access depends on
who can reach it over the network.

- `github_pull_request_delivery` matches a merge to a published release by repository and commit
  time. When commit facts are missing, it uses merge and release creation times. To find a
  deployment, it follows a merged release-pin pull request into the repository that deployed to the
  requested environment. The query prefers a deploy tag that matches the repository, environment and
  any requested target over deployment status. boxxy's stage times use that same evidence.
- `telemetry_session_model_requests` filters by session, issuer and subject so the result excludes
  requests from another sender that supplied the same session ID.
- `boxxy_cost_to_land` assigns usage to an attempt by session binding time and then checks the
  issuer and subject against that attempt's caller. Keep Claude Code's reported request cost
  separate from Codex turn cost, which covers usage reported without a price on individual requests.
  The report counts requests with no cost evidence. With costs missing, the total can be a lower
  bound. The query uses the first merge of a linked pull request as the landing time.
- `boxxy_stage_time` measures work time from settled attempts, subtracts sleep and excludes capacity
  refusals. It uses the same delivery SQL as the GitHub query to measure merge, release and deploy
  for linked pull requests. Those durations stay null when a start or end time is missing. The item
  can still have phase times before a pull request exists.

The first boxxy server counts the item's unsent facts in its own outbox, including parked facts, and
returns the count as `behind`. A zero count means boxxy sees no unsent facts for the item. Pepys can
still be processing the log or waiting for GitHub or telemetry. boxxy returns `PEPYS_UNAVAILABLE`
when the API fails, times out or returns a response boxxy cannot read. Use that error to distinguish
a failed read from a report with missing evidence.
