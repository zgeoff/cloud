# Errors and vers

Bugsink runs in the cluster as the error tracker for every project. Its notices go to boxxy through
the hq alert feed, once for each new or regressed issue. vers then moves its errors and one probe
onto this stack, and the owner takes down vers's own observability, naming each piece.

```mermaid
flowchart LR
  apps[project apps and browsers] -->|"Sentry SDK, public ingest"| bugsink[Bugsink in the cluster]
  bugsink -->|"API, over the cluster"| feed[hq alert feed]
  feed --> boxxy[boxxy bug item]
  probe[blackbox probe] --> prom[Prometheus] --> grafana[Grafana rule VersUnreachable]
```

## Contracts

### Bugsink

Bugsink runs as one StatefulSet in its own namespace, on SQLite on a `local-path-retain` volume,
with its database in the nightly backups. Its UI sits on the tailnet. Its ingest paths alone take a
public tunnel hostname, because browsers and apps on Fly post errors from outside the tailnet.

```text
https://errors.geoff.cloud/api/<project_id>/envelope/   public, through the Cloudflare tunnel
https://errors.geoff.cloud/api/<project_id>/store/      public, through the Cloudflare tunnel
https://errors.geoff.cloud/api/0/organizations/…        public, for sourcemap uploads; each needs a token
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
- The source files one item for each new issue and each regression, and nothing while an item for
  that issue is live.
- The feed keeps its read position in boxxy's volume, and resumes from it after a restart; boxxy
  files nothing under a key it already holds. With no saved position, it reads back 7 days and files
  one item that names the gap before that.
- Mute an issue in Bugsink only with an end. When a muted issue unmutes, the feed sends it as
  `regressed`, with `seenAt` set to the time of the event that unmuted it, which Bugsink's issue
  history records.
- The source files items only for the projects its config lists. Leave a paused app's projects, such
  as vers's, off the list, and their issues wait in Bugsink.
- The public hostname serves only the two ingest paths and the organization paths that a sourcemap
  upload posts to, which Bugsink refuses without an auth token. Every other path returns 404 at the
  tunnel. vers's web build takes its upload URL from the DSN's origin, so these paths have to sit on
  the DSN's host.
- Cloudflare rate-limits the public hostname to 60 requests a minute per client address, and
  Bugsink's per-project quota caps what one DSN can send. `VolumeFillingUp` watches Bugsink's volume
  like every other.
- Each project's DSN reaches its app as a secret, never in a public file. The browser DSN is the one
  exception, because the browser has to hold it.

## vers

vers sends its errors and nothing else while it is paused:

1. **Point vers's errors at the cluster** (vers, **owner**). The owner names the Fly app and the
   `SENTRY_DSN` secret of each of vers's nine apps, and the agent sets each to the DSN of the
   matching cluster project. vers's `VITE_SENTRY_DSN` variable and its sourcemap token move to the
   cluster's Bugsink in the same pull request. The web build names its project `web` in its upload
   config, so that pull request reads the project slug from a build variable set to the cluster
   project's slug. Before step 9, the agent shows that a browser error from the deployed web app
   resolves to source in the cluster's Bugsink.
2. **Probe vers from the cluster** (cloud). Add a blackbox probe of vers's public health route, and
   the `VersUnreachable` rule in [Port](./port.md#rules-added).
3. **Stop vers's telemetry and alerts** (vers, **owner**). The owner names the four
   `OTEL_EXPORTER_OTLP_*` secrets on each app, and the agent unsets them, so the apps log to stdout
   and Fly keeps the logs. Remove vers's Discord CI posts. Remove the Axiom resources from vers's
   infra program, and apply.

Removing the Axiom resources from vers's `vers-infra` program deletes its three datasets, two
tokens, notifier, seven monitors and dashboard on the next apply, with their history. The datasets
and tokens set `protect: true`, so the apply fails until they are unprotected. Do it in two applies,
each behind the owner naming the stack: the first sets `protect: false` on those five, and the
second removes every Axiom resource. The stack itself stays: it holds vers's DNS, Neon project and
GitHub settings. Before that apply, state its exact effect to Stu, and apply only on Stu's approval
of that statement.

## Teardown

The owner approves the whole list in step 9's pull request. Each line that deletes data or a live
resource also waits until the owner names its target, as its row says.

| Target                                                              | Where      | Removed by                                              |
| ------------------------------------------------------------------- | ---------- | ------------------------------------------------------- |
| the Fly app `vers-bugsink` and its seven secrets                    | Fly        | the agent, once the owner names the app and each secret |
| the `bugsink` database in the `vers` Neon project                   | Neon       | the agent, once the owner names the database            |
| the R2 bucket `vers-bugsink-files`                                  | Cloudflare | the agent, once the owner names the bucket              |
| vers's monthly Bugsink vacuum workflow and its deploy entry         | vers repo  | the agent, in the vers pull request of step 9           |
| the GitHub secret `DISCORD_WEBHOOK_URL` of vers                     | GitHub     | the agent, through vers's infra program                 |
| the 1Password items for Axiom, Bugsink and the two Discord webhooks | 1Password  | the owner                                               |
| the stu watcher's Axiom check                                       | stu repo   | the agent                                               |
| the Discord webhooks themselves                                     | Discord    | the owner                                               |

## Designer's calls and assumptions

- **Bugsink runs on SQLite in the cluster.** One node serves every project's errors at a few a day.
  Postgres would add a second database to run and back up.
- **vers's issue history stays behind.** vers is paused, and an old issue that recurs opens again as
  a new issue in the cluster's Bugsink.
- **The error path and the alert path share one hq plugin.** Both read a service in the cluster on a
  timer and file bug items, and one token secret path serves both.
- **Assumes Bugsink's API lists issues with the time each became new or regressed, and creates
  projects.** Bugsink publishes an API for issues, events and projects. Before step 7, the builder
  reads the running version's API docs. When the API can't list regressions or the event that
  unmuted an issue, the builder pins a version that can, and stops and tells Stu when none does.
- **Assumes a plugin's feed can write a file to boxxy's data volume.** The builder checks it before
  step 7. When it can't, the feed reads back 7 days on every start, and boxxy's key check files
  nothing twice.
- **Assumes Bugsink runs in about 256 MiB.** vers runs it on a 512 MB Fly machine. The builder
  measures it under load from a test project before setting the limit.

## Alternatives the owner turned down

- **Move vers's full telemetry now.** It needs an authenticated public OTLP ingest and a trace store
  in the cluster, built for one paused project.
- **Errors only, with no probe.** vers would raise no alert at all until it resumes.

## Accepted risks

- **A paused app's errors raise no item.** They reach whoever resumes the app, who sees the waiting
  issues in Bugsink.

## Builder decides

- The namespace, the tailnet hostname and the resource limits of Bugsink.
- The Job's language, and how it reads Bugsink's admin token.
- The order of the nine `SENTRY_DSN` changes.

## Out of scope

- Adding error reporting to cloud's own services. Each service's repo adds its SDK, and cloud adds
  its project.
- A trace store, and OTLP ingest from outside the tailnet.
