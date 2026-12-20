# Telemetry ingest

Cloud takes OpenTelemetry from any project that runs outside the cluster, over one public OTLP/HTTP
hostname. Each project pushes with its own token to its own paths. The ingest runs apart from the
cluster's own monitoring: its own Alloy, its own Prometheus, its own Loki, and Tempo, in the
`ingest` namespace, on a ZFS dataset with a quota. Outside traffic that floods it can fill only that
dataset and exhaust only those pods, and the cluster's own alerts keep working. Alloy stamps the
project on every signal, and counts the spans and log lines that rules read, so every rule still
reads Prometheus. Adding a project takes one cloud pull request.

```mermaid
flowchart LR
  app[project app on Fly] -->|"OTLP/HTTP, bearer token"| tunnel[Cloudflare tunnel otlp.geoff.cloud]
  tunnel --> alloy[alloy-ingest: one receiver per project]
  alloy -->|"metrics, span and log-line counts"| prom[prometheus-ingest]
  alloy -->|"logs, tenant = project"| loki[loki-ingest]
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
  limits: {
    requestBytes: 4 * 1024 * 1024,
    logBytesPerSecond: 64 * 1024,
    traceBytesPerSecond: 256 * 1024,
    metricSeries: 20_000, // IngestSeriesHigh fires at 80% of this
  },
  logCounters: [
    // each becomes log_lines_total{project, service_name, counter, <labels>}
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
// → IngestProject: the receiver, its token Secret, its tenants, its tunnel route and its counters
```

```ts
type IngestProject = {
  name: string; // lower-case kebab; unique
  repo: string; // owner/name
  limits: {
    requestBytes: number;
    logBytesPerSecond: number;
    traceBytesPerSecond: number;
    metricSeries: number;
  };
  acceptMetrics?: false; // drops the project's metrics at alloy-ingest; its logs and traces still land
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
POST https://otlp.geoff.cloud/<project>/v1/traces    public, through the Cloudflare tunnel
POST https://otlp.geoff.cloud/<project>/v1/logs
POST https://otlp.geoff.cloud/<project>/v1/metrics
     Authorization: Bearer <the project's token>
```

A project sets `OTEL_EXPORTER_OTLP_ENDPOINT=https://otlp.geoff.cloud/<project>` and
`OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer <token>`, and unsets every per-signal
`OTEL_EXPORTER_OTLP_*_HEADERS`, which would override the shared header. The OTLP SDKs add
`/v1/<signal>` to the endpoint themselves.

### What lands where

| Signal          | Store             | Labels it carries                                                                                                                                                                                                                        | Kept for |
| --------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| metrics         | prometheus-ingest | `project`, `service_name`, `deployment_environment`, and the metric's own                                                                                                                                                                | 30 days  |
| logs            | loki-ingest       | tenant `<project>`; `service_name`, `deployment_environment`, `level`                                                                                                                                                                    | 14 days  |
| traces          | Tempo             | tenant `<project>`; the span's resource attributes                                                                                                                                                                                       | 14 days  |
| span counts     | prometheus-ingest | `traces_span_metrics_calls_total` and `_duration_seconds`, by `project`, service, span name, kind, status and `http_status_code`, read from `http.response.status_code` or, when a span has only the older attribute, `http.status_code` | 30 days  |
| log-line counts | prometheus-ingest | `log_lines_total{project, service_name, counter}`, plus each counter's labels                                                                                                                                                            | 30 days  |

Grafana has one prometheus-ingest datasource, and one Loki and one Tempo datasource per project,
each of which sends the project's tenant header. A trace links to its logs in the same project's
Loki datasource, by trace ID.

## Constraints

- Each project has its own receiver in alloy-ingest, on its own three paths, with its own bearer
  token. Alloy's `otelcol.auth.bearer` reads the token from a Kubernetes Secret that Pulumi
  generates. The token is never in the repo, a log line, a host command line or a browser bundle.
- A project's tunnel route opens only once its pull request shows each of these: a request with no
  token, with a wrong token and with another project's token gets 401 on that project's paths, and
  its own token gets 200. Until then, the tunnel returns 404 for the project's paths.
- The tunnel routes only `/<project>/v1/{traces,logs,metrics}` for each declared project. Every
  other path returns 404 at the tunnel.
- Alloy sets the `project` resource attribute from the receiver, and deletes any `project` attribute
  on a data point, a log record or a span. After the metrics become Prometheus series, a
  `prometheus.relabel` sets `project` again from the receiver, so every stored series, span counts
  included, carries exactly the receiver's project.
- Alloy writes each project's logs and traces under its own tenant, with the `X-Scope-OrgID` header
  set from the receiver. loki-ingest and Tempo run with auth on, so a query sees one tenant.
- alloy-ingest refuses a request body over `requestBytes`, closes a request that takes more than 10
  seconds to read, takes at most 32 requests at once per receiver, and runs a memory limiter that
  refuses work with 429 before the pod reaches its memory limit. loki-ingest enforces each tenant's
  `logBytesPerSecond`, and Tempo each tenant's `traceBytesPerSecond` and a 5 MiB limit per trace.
- Cloudflare's rate limit on `otlp.geoff.cloud` is an edge throttle, counted per Cloudflare
  location. The limits behind it hold without it.
- Every ingest store, and Bugsink, writes to a `local-path` StorageClass on the ZFS dataset
  `tank/ingest`, which has a quota of 20 GiB. A full dataset stops only those stores.
- Each ingest pod sets a memory limit at twice its peak under the replayed sample, and none of them
  shares a pod with the cluster's own monitoring.
- `IngestSeriesHigh` fires, `acts: 'agent'`, when a recording rule in prometheus-ingest counts more
  than 80% of one project's `metricSeries`.
- `IngestRefusing` fires, `acts: 'agent'`, when alloy-ingest refuses more than 1% of one project's
  authenticated records, spans or data points for 15 minutes. A 401 for a stranger's request isn't
  counted.
- No rule fires on a pushing project's missing data, because an app that scales to zero pushes
  nothing while it idles. The project's probe rule, such as `VersUnreachable`, is its missing-data
  rule.
- A rule definition names its datasource: `cluster`, the default, or `ingest`.

## Designer's calls and assumptions

- **The ingest is a general capability.** Every project uses the same receiver shape, token, tenant,
  limits and counters, so the next project needs only a `defineIngestProject` entry and its secrets.
- **The ingest shares nothing with cluster monitoring but Grafana.** A flood from outside can fill
  its quota and exhaust its own pods, but it can't stop the cluster's Prometheus, Loki or Alloy, so
  the alerts about it still fire. Its four pods cost about 2 GB of the VM's 20 GB free.
- **Rules count in Alloy, never in the app.** vers's processes scale to zero, so an app counter
  starts at its first failure and loses it. Alloy-ingest counts every line, and the event-count
  shape catches a series that is new in the window.
- **Tempo stores the traces.** It runs in a few hundred MiB, needs no database, has tenants, and
  Grafana reads it natively. Stu is asking the owner to confirm it.
- **Assumes Alloy's `otelcol.receiver.otlp` serves custom URL paths.** The pinned chart ships Alloy
  1.20.0, and its docs list per-signal paths. The builder checks it on a local Alloy before step 8.
  When it fails, the builder stops and tells Stu: no route opens without the token check.
- **Assumes Alloy can count OTLP log lines into metrics with labels from attributes.** The path is
  `otelcol.exporter.loki` into `loki.process`, with a stage that reads the attributes and a
  `metrics` stage, then `loki.write`. The builder checks it on a local Alloy with sample lines
  before step 8.
- **Assumes the release job can write each token to the 1Password `cloud` vault.** The MCP token
  sync Job is the precedent, and it skips when the applier holds no 1Password token. When the job
  can't write the vault, the agent that sets the project's secrets reads the token from the stack
  output, and passes it on stdin.
- **Assumes `tank` has room for the quota.** The pool shows about 45 GB free. The builder checks
  that the free space stays above twice the quota before setting it.

## Accepted risks

- **A leaked token lets anyone push into that project's stores, up to its limits.** It reaches that
  project's dashboards and rules, which may fire on false data. The project's agent notices from
  `IngestSeriesHigh` or from data that doesn't match the app, and Pulumi replaces the token in one
  apply. The false data stays until it ages out.
- **One project can use up prometheus-ingest's memory and series for every project.** Prometheus has
  no per-project limit. It reaches the other pushing projects' metrics. When prometheus-ingest
  stops, the cluster's `WorkloadUnavailable` fires, and the agent finds the sender from
  alloy-ingest's accepted data points per receiver, which the cluster's Prometheus scrapes. It sets
  `acceptMetrics: false` on that project's entry, so alloy-ingest drops its metrics until the sender
  is fixed.
- **Traces and logs older than 14 days are gone.** An agent who needs one older reads the span and
  log counts, which prometheus-ingest keeps for 30 days.

## Builder decides

- The receivers' ports, the Alloy config layout and the names of the helpers that build it.
- The charts and versions of alloy-ingest, prometheus-ingest, loki-ingest and Tempo, pinned exactly.
- The size of the replayed sample, made from synthetic spans and log lines sent through the ingest.

## Out of scope

- Ingest from a browser. A browser would have to hold the token.
- gRPC OTLP. The Cloudflare tunnel carries OTLP/HTTP, and every SDK speaks it.
