# Telemetry ingest

Any project, in the cluster or outside it, sends its traces, logs and metrics to cloud's own stack
over OTLP/HTTP. One Alloy, alloy-ingest, is the only way in. It checks each project's token, stamps
the project on every signal, holds each project to its limits, and writes into the cluster's one
Prometheus and one Loki, plus Tempo. A project outside the cluster reaches alloy-ingest through one
public hostname, and a project inside reaches it at its cluster Service. Alloy counts the spans and
log lines that rules read, so every rule reads the cluster's Prometheus. Adding a project takes one
cloud pull request.

```mermaid
flowchart LR
  app[project app on Fly] -->|"OTLP/HTTP, bearer token"| tunnel[Cloudflare tunnel otlp.geoff.cloud]
  pod[project pod in the cluster] -->|"OTLP/HTTP, bearer token"| alloy
  tunnel --> alloy[alloy-ingest: one receiver per project]
  alloy -->|"metrics, span and log-line counts"| prom[cluster Prometheus]
  alloy -->|"logs, tenant = project"| loki[cluster Loki]
  alloy -->|"traces, tenant = project"| tempo[Tempo]
  prom --> grafana[Grafana rules]
```

## Contracts

### A project

```ts
// infra observability: the projects that push telemetry
const versIngest = defineIngestProject({
  name: 'vers', // the path segment, the `project` label and the Loki and Tempo tenant
  repo: 'zgeoff/vers', // where its rules' items go
  public: true, // gets a tunnel route; a project in the cluster leaves it out
  limits: {
    requestsPerMinute: 600, // per client IP and project path, at the Cloudflare edge
    requestBytes: 1024 * 1024, // decoded
    logBytesPerSecond: 2 * 1024, // Loki's limit for the tenant; 30 days of it is under 6 GiB raw
    traceBytesPerSecond: 256 * 1024,
    metricSeries: 20_000, // the project's series cap; pushed metrics stay off until the cap works
  },
  logCounters: [
    // each becomes ingest_log_lines_total{project, service_name, counter, <labels>}
    { counter: 'request-overdue', match: { body: 'request overdue' } },
    { counter: 'replay-poke-failed', match: { body: 'replay wake poke failed after every retry' } },
    {
      counter: 'replay-parked',
      match: { bodyContains: 'parking activity' },
      labels: { reason: ['durationCapExceeded', 'expired', 'unknownVersion'] },
    },
    {
      counter: 'replay-quarantined',
      match: { body: 'replay attempts exhausted; activity quarantined' },
    },
    {
      counter: 'activity-refused',
      match: { bodyPrefix: 'activity write refused: ' },
      labels: { code: 'from-attribute', reason: 'from-attribute' }, // vers types both as unions
    },
  ],
});
// → IngestProject: the receiver, its token Secret, its tenants, its route and its counters
```

```ts
type IngestProject = {
  name: string; // lower-case kebab; unique; never 'fake', the cluster's own Loki tenant
  enabled?: false; // removes the receiver and the route: the switch that stops a project at once
  repo: string; // owner/name
  public?: true;
  limits: {
    requestsPerMinute: number;
    requestBytes: number;
    logBytesPerSecond: number;
    traceBytesPerSecond: number;
    metricSeries: number;
  };
  acceptMetrics?: true; // lets the project's pushed metrics in, once the series cap works; off by default
  logCounters: LogCounter[];
};

type LogCounter = {
  counter: string; // kebab; unique within the project
  match: { body: string } | { bodyPrefix: string } | { bodyContains: string };
  // each label reads the log record's attribute of the same name. A listed value set maps any other
  // value to 'other'; 'from-attribute' trusts a union type in the sender, and still maps a 21st
  // distinct value to 'other'.
  labels?: Record<string, readonly string[] | 'from-attribute'>;
};
```

Each counter keeps its series for 24 hours after its last line, so an idle counter never expires and
comes back inside a rule's window. Rules over these counts are built with the event-count shape that
the atc sign-in rules already use, which counts a series that first appears inside the window, and
one from an Alloy that restarted in it, as a whole. A plain `increase()` misses the first event of a
new series.

### The endpoint

```text
POST https://otlp.geoff.cloud/<project>/v1/{traces,logs,metrics}        public, for public projects
POST http://alloy-ingest.observability.svc:4318/<project>/v1/{traces,logs,metrics}   in the cluster
     Authorization: Bearer <the project's token>
```

A project sets `OTEL_EXPORTER_OTLP_ENDPOINT` to its base URL above, ending at `/<project>`, and
`OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer <token>`. It unsets every per-signal
`OTEL_EXPORTER_OTLP_*_HEADERS`, which would override the shared header. The OTLP SDKs add
`/v1/<signal>` to the endpoint themselves. A project that sends only logs sets the same two
variables and exports only logs.

### What lands where

| Signal          | Store              | Labels it carries                                                                                                                                                                                                                               | Kept for |
| --------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| metrics         | cluster Prometheus | `project`, `service_name`, `deployment_environment`, and the metric's own, under `ingest_<project>_`                                                                                                                                            | 30 days  |
| logs            | cluster Loki       | tenant `<project>`; `service_name`, `deployment_environment`, `level`                                                                                                                                                                           | 30 days  |
| traces          | Tempo              | tenant `<project>`; the span's resource attributes                                                                                                                                                                                              | 30 days  |
| span counts     | cluster Prometheus | `ingest_traces_span_metrics_calls_total` and `_duration_seconds`, by `project`, service, span name, kind, status and `http_status_code`, read from `http.response.status_code` or, when a span has only the older attribute, `http.status_code` | 30 days  |
| log-line counts | cluster Prometheus | `ingest_log_lines_total{project, service_name, counter}`, plus each counter's labels                                                                                                                                                            | 30 days  |

Grafana keeps its one Prometheus datasource, and its Loki datasource for the cluster's own logs. It
gains one Loki and one Tempo datasource per project, each of which sends the project's tenant
header. A trace links to its logs in the same project's Loki datasource, by trace ID.

## Constraints

- Each project has its own receiver in alloy-ingest, on its own three paths, with its own bearer
  token. Alloy's `otelcol.auth.bearer` reads the token from a Kubernetes Secret that Pulumi
  generates. The token is never in the repo, a log line, a host command line or a browser bundle.
  Pulumi replaces a project's token in one apply. The revocation counts as done only once the old
  token gets 401 on all three paths of every serving alloy-ingest pod. When the new receiver fails
  to start, `enabled: false` stops the project.
- A public project's tunnel route opens only once its pull request shows each of these: a request
  with no token, with a wrong token and with another project's token gets 401 on that project's
  paths, and its own token gets 200. Until then, the tunnel returns 404 for the project's paths.
- The tunnel routes only `/<project>/v1/{traces,logs,metrics}` for each public project. Every other
  path returns 404 at the tunnel.
- alloy-ingest names every series it writes with the prefix `ingest_`: `ingest_<project>_<name>` for
  a pushed metric, and `ingest_log_lines_total` and `ingest_traces_span_metrics_*` for the counts it
  derives. No cluster rule or recording rule reads a name with that prefix, except the rules
  declared for an ingest project, so no pushed series can satisfy or suppress a cluster rule.
- Alloy sets the `project` resource attribute from the receiver, and deletes any `project` attribute
  on a data point, a log record or a span. After the metrics become Prometheus series, a
  `prometheus.relabel` sets `project` again from the receiver, so every series alloy-ingest writes,
  span counts included, carries exactly the receiver's project.
- Step 8 turns on Loki's tenants before alloy-ingest has any receiver, opens a project's receiver on
  the cluster Service first, and opens its tunnel route only once a stored-marker test through that
  Service passes: a marker sent with the project's token appears only in that project's Loki and
  Tempo tenant, never in `fake` or another tenant, and the trace links to its logs.
- The cluster's Loki runs with auth on. The cluster's Alloy writes the cluster's own logs under
  tenant `fake`, the ID Loki gives every line while auth is off, so their history stays readable.
  Grafana's cluster Loki datasource sends `fake` too. alloy-ingest discards any tenant header a
  sender sets. alloy-ingest writes each project's logs and traces under the project's tenant, with
  the `X-Scope-OrgID` header set from the receiver. Tempo runs with multi-tenancy on.
- Loki holds each project's tenant to its `logBytesPerSecond`, and the `fake` tenant to the
  cluster's `ingestion_rate_mb: 0.016` today. Tempo holds each tenant to its `traceBytesPerSecond`
  and a 5 MiB limit per trace.
- alloy-ingest refuses a request body over `requestBytes`, closes a request that takes more than 10
  seconds to read, takes at most 8 requests at once per receiver and 32 across all of them, checks
  the token before it reads the body, and runs a memory limiter that refuses work with 429 before
  the pod reaches its memory limit. Cloudflare holds each client IP to the project's
  `requestsPerMinute` on that project's path prefix, so a stranger uses up only their own allowance.
- alloy-ingest drops every pushed metric of a project until its entry sets `acceptMetrics: true`,
  and an entry may set it only once the series cap below works.
- alloy-ingest counts each project's series as it forwards them, within a batch and across
  concurrent requests, and drops each data point that would make a series past the project's
  `metricSeries`.
- The derived counts are bounded by construction. Each log counter maps a label's 21st value to
  `other`, the span metrics keep at most 200 span names per service, and every derived count keeps
  at most 10 service names per project, mapping the rest to `other`.
- The cluster's Prometheus turns on its remote-write receiver, and takes remote writes only on its
  cluster Service. No route outside the cluster reaches it.
- Tempo writes to the ZFS dataset `tank/ingest/tempo`, with a quota of 12 GiB, and Bugsink to
  `tank/ingest/bugsink`, with a quota of 8 GiB, each through its own `local-path` StorageClass on
  the dataset's mountpoint. Neither can fill the other's space.
- Prometheus and Loki keep their volumes on `tank/cloud/rancher`, beside the k3s datastore.
  Prometheus's `retentionSize` of 8 GB bounds it. The sum of every project's `logBytesPerSecond`
  stays at or under 4 KiB a second, so 30 days of project logs stay under 11 GiB before Loki
  compresses them, and `defineIngestProject` refuses a project that would pass it.
- alloy-ingest's memory limit is 384 MiB, and Tempo's is 512 MiB. Each requests 64 MiB and runs at
  the lowest PriorityClass in the cluster, so under memory pressure the kubelet evicts them first.
- `IngestSeriesHigh` fires, `acts: 'agent'`, when a project passes 80% of its `metricSeries`.
- `IngestRefusing` fires, `acts: 'agent'`, when alloy-ingest refuses more than 1% of one project's
  authenticated records, spans or data points for 15 minutes. A 401 for a stranger's request isn't
  counted.
- No rule fires on a pushing project's missing data, because an app that scales to zero pushes
  nothing while it idles. The project's probe rule, such as `VersUnreachable`, is its missing-data
  rule.

## Designer's calls and assumptions

- **The ingest is a general capability.** Every project uses the same receiver shape, token, tenant,
  limits and counters, so the next project needs only a `defineIngestProject` entry and its secrets.
- **Rules count in Alloy, never in the app.** vers's processes scale to zero, so an app counter
  starts at its first failure and loses it. alloy-ingest counts every line, and the event-count
  shape catches a series that is new in the window.
- **Assumes Alloy's `otelcol.receiver.otlp` serves custom URL paths.** The pinned chart ships Alloy
  1.20.0, and its docs list per-signal paths. The builder checks it on a local Alloy before step 8.
  When it fails, the builder stops and tells Stu: no route opens without the token check.
- **Assumes Alloy can count OTLP log lines into metrics with labels from attributes.** The path is
  `otelcol.exporter.loki` into `loki.process`, with a stage that reads the attributes and a
  `metrics` stage, then `loki.write`. The builder checks it on a local Alloy with sample lines
  before step 8.
- **Assumes Alloy can hold a project to a series cap, and the span metrics to 200 span names.**
  Prometheus has no limit per label value, so both live in alloy-ingest. The builder checks for each
  before step 8. When the series cap has no component, every project's pushed metrics stay off, and
  vers's rules still work, because they read only the derived counts. When the span-name limit has
  none, the span metrics drop the span name and keep the other labels.
- **Assumes the release job can write each token to the 1Password `cloud` vault.** The job passes
  the token to `op` only as an item template on stdin, never as an argument, because an argument
  shows in the process list. The MCP token sync passes its key as an argument today, and step 1
  fixes it. When the job can't write the vault, the agent that sets the project's secrets reads the
  token from a stack output that Pulumi marks secret, and passes it on stdin.
- **Sizes the quota from the host, measured on 2026-12-20.** `zfs list` on the host gave `tank` 42.7
  GiB available to a new dataset. The pool has 75.3 GiB free by `zpool list`, but the 60 GiB zvol
  `tank/cloud/rancher` reserves its unused part. `df` gave `/` 171 GiB free, but that ext4 volume
  holds the Nix store and enforces no quota, so the ingest stays off it. vers sent 217,000 log lines
  and spans in the 30 days to 2026-12-20, by Axiom, and at most 14,700 in a day. Even at 2 KiB each,
  that is under 0.5 GiB a month. The builder checks that `tank` still has twice the quota free
  before creating the dataset, and halves the quota when it doesn't.
- **Sizes memory from the host's normal headroom.** Prometheus gave 31.3 GiB of memory and about 18
  GiB available on a normal day, measured on 2026-12-20. alloy-ingest and Tempo add at most 896 MiB.
  The week's lowest point, 3.0 GiB, came from a boxxy fault, so the sizing leaves it out.
- **Assumes k3s's bundled local-path provisioner reads a node path per StorageClass.** The builder
  checks for `storageClassConfigs` support before step 7. When it lacks it, the builder makes static
  `local` PersistentVolumes on the dataset's mountpoint.

## Accepted risks

- **A flood that gets past the limits can slow or stop the cluster's own monitoring.** It reaches
  every alert, because Prometheus and Loki are shared. The stu watcher on the owner's PC notices
  when Grafana's `Heartbeat` stops, and tells Stu. The agent finds the project from alloy-ingest's
  accepted data per receiver, and sets `enabled: false` on that project in one apply.
- **A leaked token lets anyone push into that project's stores, up to its limits.** It reaches that
  project's dashboards and rules, which may fire on false data. The project's agent notices from
  `IngestSeriesHigh` or from data that doesn't match the app, and Pulumi replaces the token in one
  apply. The false data stays until it ages out.
- **A pod in the cluster can write to Prometheus directly, past alloy-ingest.** It reaches the
  metrics of whichever project it names. Only the owner's own workloads run in the cluster, and the
  series shows up with no matching receiver count.
- **A stranger who shares a project's public IP can use up its edge allowance.** Fly's apps share
  egress IPs, so a flood from another Fly app can make Cloudflare block vers's telemetry from that
  IP. It reaches vers's agent, who sees a gap in its logs and traces, and raises the limit or waits
  out the block. The gap stays, and no data reaches the wrong tenant.
- **Project logs and Prometheus's write-ahead log share the rancher volume with k3s.** No quota
  holds them, but the limits do: project logs stay under 11 GiB raw in 30 days, and Prometheus stays
  inside its series cap and `retentionSize`. When the volume fills anyway, the cluster's volume rule
  tells an agent, who sets `enabled: false` on the sender.
- **Traces and logs older than 30 days are gone.** An agent who needs one older reads the span and
  log counts, which Prometheus keeps for 30 days too, so nothing older than 30 days remains.

## Alternatives the owner turned down

- **A separate ingest stack.** Its own Alloy, Prometheus, Loki and Tempo on `tank/ingest` would keep
  a flood from outside away from the cluster's own alerts, at about 1.75 GiB of memory and a second
  stack to run. Measured traffic is tiny, only the owner's projects push, and the tokens are
  revocable. Split the ingest out when a project's pushed series pass a quarter of the cluster's
  Prometheus, or its logs pass the cluster's own.

## Builder decides

- The receivers' ports, the Alloy config layout and the names of the helpers that build it.
- The charts and versions of alloy-ingest and Tempo, pinned exactly.
- The size of the replayed sample, made from synthetic spans and log lines sent through the ingest.

## Out of scope

- Ingest from a browser. A browser would have to hold the token.
- gRPC OTLP. The Cloudflare tunnel carries OTLP/HTTP, and every SDK speaks it.
