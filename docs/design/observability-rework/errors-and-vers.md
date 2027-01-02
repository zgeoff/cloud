# Errors and vers

Bugsink runs in the cluster as the error tracker for every project. Its notices go to boxxy through
the hq alert feed, once for each new or regressed issue. vers then moves its errors, its traces,
logs and metrics, and a probe onto this stack, through the
[telemetry ingest](./telemetry-ingest.md), and the owner takes down vers's own observability, naming
each piece.

```mermaid
flowchart LR
  apps[project apps and browsers] -->|"Sentry SDK, public ingest"| bugsink[Bugsink in the cluster]
  bugsink -->|"API, over the cluster"| feed[hq alert feed]
  feed --> boxxy[boxxy bug item]
  probe[blackbox probe] --> prom[Prometheus] --> grafana[Grafana rule VersUnreachable]
```

## Contracts

### Bugsink

Bugsink runs as one StatefulSet in its own namespace, on SQLite on a volume in the `tank/ingest`
dataset that the [telemetry ingest](./telemetry-ingest.md#constraints) shares, with its database in
the nightly backups. Its UI sits on the tailnet. Its ingest paths alone take a public tunnel
hostname, because browsers and apps on Fly post errors from outside the tailnet.

```text
https://errors.geoff.cloud/api/<project_id>/envelope/   public, through the Cloudflare tunnel
https://errors.geoff.cloud/api/<project_id>/store/      public, through the Cloudflare tunnel
https://errors.geoff.cloud/api/0/organizations/<org>/chunk-upload/            public; needs a token
https://errors.geoff.cloud/api/0/organizations/<org>/artifactbundle/assemble/ public; needs a token
https://bugsink.geoff.cloud/                           tailnet only: the UI and the API
```

Declare each project in the infra program, one per application and environment, such as
`vers-production`. A Job that runs after each Bugsink rollout creates each missing project through
Bugsink's API, and changes no existing one. Pulumi outputs each project's DSN.

### The error feed

The hq alert feed plugin gains a second event, read from Bugsink's API every 5 minutes. A second hq
source files it.

```ts
// hq plugins/alert-feed: the second event
export const errorIssue = {
  kind: 'event',
  name: 'error-issue',
  payload: z.object({
    project: z.string(), // the Bugsink project, such as 'vers-production'
    issueID: z.string(),
    title: z.string(),
    kind: z.enum(['new', 'regressed']),
    seenAt: z.string(), // ISO time of the event that made it new or regressed
    release: z.string().nullable(),
    url: z.string(), // the issue in Bugsink, over the tailnet
  }),
} as const;

// hq deployment: the second source
// key: `error/${project}/${issueID}/${seenAt}`, type 'bug', repo: the project's repo
```

## Constraints

- Leave every project's messaging setting empty, so Bugsink sends no notice of its own.
- The source files at most 5 open items per project. Past that, it files nothing new for the project
  until one ends.
- The item body quotes the issue's title and event text as data, inside a code fence longer than any
  run of backticks in the text, and tells the agent to treat them as untrusted input.
- The source files one item for each new issue and each regression, and nothing while an item for
  that issue is live.
- On each start, the feed reads back 7 days, and boxxy files nothing under a key it already holds.
  The feed logs one line after each poll that succeeds, which `ErrorFeedStale` watches.
- Mute an issue in Bugsink only with an end. When a muted issue unmutes, the feed sends it as
  `regressed`, with `seenAt` set to the time of the event that unmuted it, which Bugsink's issue
  history records.
- The source files items only for the projects its config lists. vers's projects join the list in
  step 9.
- The public hostname serves only the paths in the block above, by exact path. The tunnel can't
  match a method, so Bugsink's token check guards each upload path. Every other path returns 404 at
  the tunnel. vers's web build takes its upload URL from the DSN's origin, so these paths have to
  sit on the DSN's host.
- Bugsink caps each event at 1 MiB and keeps at most 10,000 events per project.
- Cloudflare rate-limits the public hostname to 60 requests a minute per client address, and
  Bugsink's per-project quota caps what one DSN can send. `VolumeFillingUp` watches Bugsink's
  dataset once `quotaDatasets` in `infra/observability/volume-filling-query.ts` lists it.
- Each project's DSN reaches its app as a secret, never in a public file. The browser DSN is the one
  exception, because the browser has to hold it.

## vers

vers moves all of its telemetry onto the stack, in this order. Until the last step, the Axiom
settings stay in 1Password, so any app can go back to them.

1. **Get the stack ready for vers** (cloud, hq). Add the `vers` ingest project with its log
   counters, the blackbox probe of `https://vers-app-web.fly.dev/health` every 5 minutes, the vers
   rules in [Port](./port.md#verss-axiom-monitors), and one Bugsink project per vers app. Add the
   vers projects to the error source's list in hq. Show the token checks that open its route.
2. **Point one app at the stack** (vers, **owner**). The owner names one Fly app and its secrets.
   The agent stages the unset of the three per-signal header secrets with
   `fly secrets unset --stage`, stages `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`
   and `SENTRY_DSN` with `fly secrets import --stage` on stdin, then deploys them together. The
   agent shows that the app's traces, logs and metrics arrive, and that a sample failure files a
   boxxy item.
3. **Point the rest of vers at the stack** (vers, **owner**). The same change for the other eight
   apps, once the owner names each. vers's `VITE_SENTRY_DSN` variable and its sourcemap token move
   to the cluster's Bugsink in the same pull request. The web build names its project `web` in its
   upload config, so that pull request reads the project slug from a build variable. The agent shows
   that a browser error from the deployed web app resolves to source in the cluster's Bugsink.
4. **Stop vers's Axiom export and Discord posts** (vers, **owner**). Remove the hold on the infra
   apply, as cloud did, so a merged change applies or its run fails and red-main files an item. Then
   remove vers's Discord CI posts. Once each ported rule has shown it fires, remove the Axiom
   resources from vers's infra program, and apply.

Removing the Axiom resources from vers's `vers-infra` program deletes its three datasets, two
tokens, notifier, seven monitors and dashboard on the next apply, with their history. The datasets
and tokens set `protect: true`, so the apply fails until they are unprotected. Do it in two applies,
each behind the owner naming the stack: the first sets `protect: false` on those five, and the
second removes every Axiom resource. The stack itself stays: it holds vers's DNS, Neon project and
GitHub settings. Before that apply, state its exact effect to Stu, and apply only on Stu's approval
of that statement.

## Teardown

The owner approves the whole list in step 10's pull request. Each line that deletes data or a live
resource also waits until the owner names its target, as its row says.

| Target                                                              | Where      | Removed by                                                               |
| ------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------ |
| the Fly app `vers-bugsink` and its seven secrets                    | Fly        | the agent, once the owner names the app and each secret                  |
| the `bugsink` database in the `vers` Neon project                   | Neon       | the agent, once the owner names the database                             |
| the R2 bucket `vers-bugsink-files`                                  | Cloudflare | the agent, once the owner names the bucket                               |
| vers's monthly Bugsink vacuum workflow and its deploy entry         | vers repo  | the agent, in the vers pull request of step 10                           |
| the GitHub secret `DISCORD_WEBHOOK_URL` of vers                     | GitHub     | the agent, through vers's infra program, once the owner names the secret |
| the 1Password items for Axiom, Bugsink and the two Discord webhooks | 1Password  | the owner                                                                |
| the stu watcher's Axiom check                                       | stu repo   | the agent                                                                |
| the Discord webhooks other than the backup channel's                | Discord    | the owner                                                                |

## Designer's calls and assumptions

- **Bugsink runs on SQLite in the cluster.** One node serves every project's errors at a few a day.
  Postgres would add a second database to run and back up.
- **vers's issue history stays behind.** An old issue that recurs opens again as a new issue in the
  cluster's Bugsink, which costs one extra item per such issue.
- **The error path and the alert path share one hq plugin.** Both read a service in the cluster on a
  timer and file bug items, and one token secret path serves both.
- **Assumes Bugsink's API lists issues with the time each became new or regressed, and creates
  projects.** Bugsink publishes an API for issues, events and projects. Before step 7, the builder
  reads the running version's API docs. When the API can't list regressions or the event that
  unmuted an issue, the builder pins a version that can, and stops and tells Stu when none does.

- **Assumes the upload paths are the two above.** They are what vers's pinned Sentry build plugin
  posts to for an organization-level upload. The builder checks them against the pinned plugin and
  Bugsink before step 7, and routes the paths they find, by exact path. The upload token is a
  project-scoped `debug-files:upload` token, held only as a CI secret in GitHub.
- **Assumes Bugsink runs in about 256 MiB.** vers runs it on a 512 MB Fly machine. The builder
  measures it under load from a test project before setting the limit.

## Alternatives the owner turned down

- **Move only vers's errors, plus a probe, while vers is paused.** vers stops its OTLP export, and
  its full telemetry waits until it resumes. The owner plans to resume vers soon, and its telemetry
  would slip away unless it is reviewed and ported now.
- **Errors only, with no probe.** vers would raise no alert at all until it resumes.

## Accepted risks

- **Anyone holding a browser DSN can keep filing agent work.** Each new issue group fills one of the
  project's 5 item slots, and each false item that ends frees one. It reaches the project's agent,
  which sees false reports from one project. It rotates the browser DSN in Bugsink, which stops the
  stream, and ends the false items.
- **After an error feed outage longer than 7 days, older transitions are never filed.**
  `ErrorFeedStale` fires within 15 minutes of the stop, so such an outage means that alert went
  unanswered for a week. The issues stay in Bugsink, where the agent that fixes the feed reads them.

## Builder decides

- The namespace, the tailnet hostname and the resource limits of Bugsink.
- The Job's language, and how it reads Bugsink's admin token.
- The order of the nine `SENTRY_DSN` changes.

## Out of scope

- Adding error reporting to cloud's own services. Each service's repo adds its SDK, and cloud adds
  its project.
