# Telemetry ingest

Cloud takes OpenTelemetry from any project that runs outside the cluster, over one public OTLP/HTTP
hostname. Each project pushes with its own token to its own path. Alloy checks the token, stamps the
project on every signal, and sends metrics to Prometheus, logs to Loki and traces to Tempo. Alloy
also counts spans and log lines that match, as Prometheus metrics, so every rule still reads
Prometheus. Adding a project takes one cloud pull request.

```mermaid
flowchart LR
  app[project app on Fly] -->|"OTLP/HTTP, bearer token"| tunnel[Cloudflare tunnel otlp.geoff.cloud]
  tunnel --> alloy[Alloy: one receiver per project]
  alloy -->|metrics| prom[Prometheus OTLP receiver]
  alloy -->|logs| loki[Loki]
  alloy -->|traces| tempo[Tempo]
  alloy -->|"span and log-line counts"| prom
  prom --> grafana[Grafana rules]
```

## Contracts

### A project

```ts
// infra observability: the projects that push telemetry
const versIngest = defineIngestProject({
  name: 'vers', // the path segment and the `project` label on every signal
  repo: 'zgeoff/vers', // where its rules' items go
  limits: {
    requestBytes: 4 * 1024 * 1024,
    requestsPerMinute: 600,
    metricSeries: 20_000, // IngestSeriesHigh fires past this
  },
  logCounters: [
    // each becomes log_lines_total{project, service, counter}
    { counter: 'request-overdue', match: { body: 'request overdue' } },
    { counter: 'replay-poke-failed', match: { body: 'replay wake poke failed after every retry' } },
    {
      counter: 'replay-parked',
      match: { bodyPrefix: 'parking activity' },
      labelFromBody: 'reason',
    },
    {
      counter: 'replay-quarantined',
      match: { body: 'replay attempts exhausted; activity quarantined' },
    },
    {
      counter: 'activity-refused',
      match: { bodyPrefix: 'activity write refused: ' },
      labelFromBody: 'reason',
    },
  ],
});
// → IngestProject: the receiver, its token, its tunnel route and its counters
```

```ts
type IngestProject = {
  name: string; // lower-case kebab; unique
  repo: string; // owner/name
  limits: { requestBytes: number; requestsPerMinute: number; metricSeries: number };
  logCounters: LogCounter[];
};

type LogCounter = {
  counter: string; // kebab; unique within the project
  match: { body: string } | { bodyPrefix: string }; // exact text of the log line's body
  labelFromBody?: string; // the label that keeps the rest of the body after the prefix; at most 20 values
};
```

### The endpoint

```text
POST https://otlp.geoff.cloud/<project>/v1/traces    public, through the Cloudflare tunnel
POST https://otlp.geoff.cloud/<project>/v1/logs
POST https://otlp.geoff.cloud/<project>/v1/metrics
     Authorization: Bearer <the project's token>
```

A project sets `OTEL_EXPORTER_OTLP_ENDPOINT=https://otlp.geoff.cloud/<project>` and
`OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer <token>`. The OTLP SDKs add `/v1/<signal>` to that
endpoint themselves.

### What lands where

| Signal          | Store      | Labels it carries                                                                                | Kept for |
| --------------- | ---------- | ------------------------------------------------------------------------------------------------ | -------- |
| metrics         | Prometheus | `project`, `service_name`, `deployment_environment`, and the metric's own                        | 30 days  |
| logs            | Loki       | `project`, `service_name`, `deployment_environment`, `level`                                     | 30 days  |
| traces          | Tempo      | the span's resource attributes, with `project` set by Alloy                                      | 14 days  |
| span counts     | Prometheus | `traces_span_metrics_calls_total` and `_duration_seconds` by service, span name, kind and status | 30 days  |
| log-line counts | Prometheus | `log_lines_total{project, service, counter}`, plus `labelFromBody`                               | 30 days  |

## Constraints

- Each project has its own Alloy OTLP receiver, on its own port and its own three paths, with its
  own bearer token. A token opens only its own project's paths.
- Alloy sets the `project` resource attribute from the receiver, and overwrites any `project` the
  sender set.
- The tunnel routes only `/<project>/v1/{traces,logs,metrics}` for each declared project. Every
  other path returns 404 at the tunnel.
- Cloudflare rate-limits each project's paths to its `requestsPerMinute`, and Alloy refuses a
  request body over `requestBytes`.
- Pulumi generates each token, stores it in the 1Password `cloud` vault, and gives Alloy only its
  hash. The token reaches the project as a secret, never in a public file or a browser bundle.
- Prometheus takes OTLP with `--web.enable-otlp-receiver`, and promotes only `project`,
  `service.name` and `deployment.environment` to labels.
- Alloy computes span metrics with a duration bucket at 30 seconds, and drops a span's `http.target`
  and `url.full` from their labels, so a path with an ID never becomes a label.
- `IngestSeriesHigh` fires, `acts: 'agent'`, when one project's series count passes `metricSeries`.
- `IngestRefusing` fires, `acts: 'agent'`, when Alloy refuses more than 1% of one project's requests
  for 15 minutes.
- No rule fires on a pushing project's missing data, because an app that scales to zero pushes
  nothing while it idles. The project's probe rule, such as `VersUnreachable`, is its missing-data
  rule.
- Tempo runs as one binary, on a `local-path-retain` volume, with its blocks out of the nightly
  backups. Grafana links each trace to its logs in Loki by trace ID.

## Designer's calls and assumptions

- **The ingest is a general capability.** Every project uses the same receiver shape, token, limits
  and counters, so the next project needs only a `defineIngestProject` entry and its secrets.
- **Alloy is the gateway.** It already runs in the cluster and ships the host journal, and it is an
  OpenTelemetry Collector distribution. A per-project receiver keeps the token check inside Alloy's
  standard bearer authenticator, with no auth service to build.
- **Rules count in Alloy, never in the app.** vers's processes scale to zero, so an app counter
  starts at its first failure, and `increase()` misses a lone event. Alloy runs all the time, so its
  counts don't reset with the app. Each count is a Prometheus metric, so every rule keeps one
  Prometheus query and a promtool test.
- **Tempo stores the traces.** It runs in a few hundred MiB, needs no database, and Grafana reads it
  natively. Stu is asking the owner to confirm it.
- **Assumes Alloy's `otelcol.receiver.otlp` serves custom paths, and `otelcol.auth.bearer` checks a
  token on the server side.** The builder checks both against the Alloy docs for the pinned chart
  before step 8. When either fails, the builder routes each project to its receiver by port alone,
  at the tunnel, and keeps one token per receiver.
- **Assumes Alloy can count OTLP log lines into Prometheus metrics.** The path is
  `otelcol.exporter.loki` into `loki.process` with a `metrics` stage, then `loki.write`. The builder
  checks it on a local Alloy with a sample line before step 8.
- **Assumes the VM holds Tempo and the extra series.** The VM has 32 GB with 59% free. The builder
  measures Tempo and Alloy under a replayed hour of vers traffic, and sets their limits at twice the
  peak.

## Accepted risks

- **A leaked token lets anyone push into that project's stores, up to its limits.** It reaches the
  project's dashboards and rules, which may fire on false data. The agent that owns the project
  notices from `IngestSeriesHigh` or from data that doesn't match the app, and Pulumi replaces the
  token in one apply.
- **Traces older than 14 days are gone.** An agent who needs one older reads the logs, which Loki
  keeps for 30 days.

## Builder decides

- The receivers' ports, the Alloy config layout and the names of the helpers that build it.
- Tempo's chart values, its volume size and the block retention settings beyond the 14 days.
- How the Grafana Tempo datasource links traces to logs.

## Out of scope

- Ingest from a browser. A browser would have to hold the token.
- gRPC OTLP. The Cloudflare tunnel carries OTLP/HTTP, and every SDK speaks it.
