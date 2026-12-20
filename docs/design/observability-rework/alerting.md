# Alerting

Grafana evaluates every alert rule, from one definition per rule in the infra program. Two readers
pull the firing alerts: the hq alert feed files the `agent` ones as boxxy items, and the stu watcher
on the owner's PC sends Stu the rest. The watcher also checks from outside that Grafana is alive.
Nothing posts to Discord.

```mermaid
flowchart LR
  def[rule definition] -->|"Pulumi Grafana provider"| rules[Grafana rule groups]
  def -->|"generated rule file"| promtool[promtool test rules in CI]
  rules --> am[Grafana's alert list]
  am -->|"acts=agent"| feed[hq alert feed]
  am -->|"acts=owner, folder alert-path"| watcher[stu watcher]
  feed --> boxxy[boxxy]
  watcher --> stu[Stu]
```

## Contracts

### The rule definition

The infra observability module declares each rule once. One builder turns the list into Grafana rule
groups through the Pulumi Grafana provider. A second builder writes the same rules into a Prometheus
rule file that `promtool test rules` runs in CI.

```ts
const backupStale = defineRule({
  name: 'PepysBackupStale',
  folder: 'services',
  query:
    'time() - kube_cronjob_status_last_successful_time{namespace="pepys", cronjob="pepys-backup"}',
  condition: '> 1.5 * 86400',
  for: '10m',
  noData: 'alerting',
  acts: 'agent',
  service: 'pepys',
  target: 'the nightly backup succeeds at least once every 36 hours',
  summary: 'The pepys backup has not succeeded for over 36 hours.',
  firstStep: 'Read the logs of the last pepys-backup job, fix the cause, and run the job again.',
});
// → AlertRule, which buildGrafanaRuleGroups and buildPrometheusRuleFile both take
```

```ts
// infra observability module
interface AlertRule {
  name: string; // PascalCase, unique across every folder
  folder: 'cluster' | 'host' | 'services' | 'security' | 'alert-path';
  query: string; // PromQL over the Prometheus datasource, or LogQL with datasource: 'loki'
  datasource?: 'prometheus' | 'loki'; // default 'prometheus'
  condition: string; // the comparison applied to the query, such as '> 0'
  for: string; // '2m' to '15m'; '0m' only for an event count over a window
  noData: 'alerting' | 'ok'; // no default: each rule chooses
  acts: 'agent' | 'owner' | 'none';
  service: string; // the service the rule watches, such as 'pepys' or 'host'
  target: string; // the written target or declared schedule the threshold comes from
  summary: string; // the symptom, in one sentence
  firstStep: string; // what to do first; never empty
  runbook?: string; // a link into docs/runbooks
}
```

Grafana stores `acts`, `service` and `folder` as labels, and `summary`, `firstStep`, `target` and
`runbook` as annotations, so both readers get them with each alert.

### Folders

| Folder       | Holds                                                              | Read by                                |
| ------------ | ------------------------------------------------------------------ | -------------------------------------- |
| `cluster`    | k3s, workloads, volumes, certificates, scrape targets              | the label `acts`                       |
| `host`       | the host timers, imp, disk, memory, the drift check, host switches | the label `acts`                       |
| `services`   | nixie, boxxy, pepys, atc, files and each project's own rules       | the label `acts`                       |
| `security`   | the atc gateway's sign-in events                                   | the label `acts`                       |
| `alert-path` | the heartbeat, and the rules that watch the alert path itself      | the stu watcher, whatever `acts` holds |

The `alert-path` folder holds the rules whose fault would stop an `agent` alert reaching boxxy:
boxxy down, the alert feed stale, and Prometheus not answering Grafana. The hq feed skips that
folder, so a fault in boxxy never waits on boxxy.

### The hq alert feed

The hq plugin `@zgeoff/boxxy-alert-feed` declares the event, and its server part runs one feed that
reads Grafana's alert list every minute. hq's deployment declares the source that files the items,
as the red-main source does. boxxy's core gains nothing.

```ts
// hq plugins/alert-feed: the event
export const alertFiring = defineEvent({
  name: 'alertFiring',
  payload: z.object({
    alertname: z.string(),
    fingerprint: z.string(), // Grafana's fingerprint of the alert's labels
    startsAt: z.string(), // ISO time the alert began firing
    service: z.string(),
    summary: z.string(),
    firstStep: z.string(),
    target: z.string(),
    labels: z.record(z.string()), // every label, for the item body
    generatorURL: z.string(), // the rule in Grafana, over the tailnet
  }),
});
```

```ts
// hq deployment sources/alert-firing.ts
export const alertFiringSource = defineSource({
  name: 'alert-firing',
  on: alertFiring,
  file: (fired) => [
    {
      key: `alert/${fired.payload.alertname}/${fired.payload.fingerprint}/${fired.payload.startsAt}`,
      type: 'bug',
      title: `${fired.payload.summary}`,
      body: renderAlertBody(fired.payload),
      fields: { repo: 'zgeoff/cloud', acceptance: [alertAcceptance] },
    },
  ],
});
```

```http
GET /api/alertmanager/grafana/api/v2/alerts?active=true&silenced=false&inhibited=false&filter=acts%3D%22agent%22
Authorization: Bearer <boxxy's Grafana token>

200 [{ "labels": { "alertname": "PepysBackupStale", "acts": "agent", ... },
       "annotations": { "summary": "...", "firstStep": "..." },
       "fingerprint": "6f2c...", "startsAt": "2026-12-20T04:10:00Z", ... }]
```

### The stu watcher

The watcher in the stu repo keeps its shape: a timer once a minute, a stable key per fault, one
message when a fault opens and one when it clears, sent over the local atc daemon. Its checks become
these, and the Axiom check goes with vers's teardown.

| Check            | Kind              | Opens a fault when                                                                                        |
| ---------------- | ----------------- | --------------------------------------------------------------------------------------------------------- |
| `grafana`        | `alerts-grafana`  | an alert in the `alert-path` folder, or labelled `acts="owner"`, fires; until step 5, also `acts="agent"` |
| `heartbeat`      | `alerts-grafana`  | Grafana doesn't answer, or its list holds no firing `Heartbeat` alert                                     |
| `public-gateway` | `http`            | the atc gateway's public metadata route fails from the PC, through Cloudflare                             |
| `claude-quota`   | `quota-anthropic` | a Claude account slot passes its weekly limit, as today                                                   |

## Constraints

- Every rule passes the five tests in the
  [observability-design skill](https://github.com/zgeoff/skills/tree/main/skills/observability-design),
  and its pull request records the answers.
- `defineRule` refuses a rule with an empty `firstStep` or `target`, and a `for` of `0m` on a query
  with no range window.
- Every rule has a `promtool test rules` case that fires it and one that clears it. A Loki rule has
  a test against a local Loki in its place.
- Every scrape target, host timer and probe has a rule that fires on its missing data.
- `Heartbeat` fires always, sits in `alert-path`, and is never silenced.
- No Grafana contact point posts outside the cluster. The default notification policy points at a
  contact point that delivers nowhere.
- Every rule sets the execution error state to `KeepLast`, except the rule in `alert-path` that
  fires when Prometheus doesn't answer Grafana. One dead datasource then raises one alert, not 40.
- Prometheus sets a sample limit on every scrape target, and a rule in `cluster` fires when a target
  hits it.
- The hq source files nothing for an alert whose fingerprint has a live item, and nothing for an
  alert name with 3 live items. The second guard holds a rule that fires per object to 3 items while
  it gets fixed.
- An alert that resolves leaves its item open. The item's body tells the agent to check the alert in
  Grafana, and to end the item once the fault is fixed and the alert has resolved.
- The feed delivers an alert only after it has fired for 2 minutes past its `for`, so a flap that
  resolves on its own files nothing.
- The feed reads Grafana with a Viewer service account token. That token never reaches the stu
  watcher, which reads with its own.
- Silences in Grafana carry a reason and a link, and end within 31 days.

## The monthly review

An hq source with a schedule trigger files one review item on the first of each month. Its body
lists, for the month:

- each rule that fired, with how many items it filed and how many ended with no change;
- each silence, with its reason and end;
- each alert the watcher sent Stu, and each that reached the owner.

The agent on the item rewrites or deletes each rule that two reviews in a row found firing with
nobody acting, or silenced, in a cloud pull request. Keep what reaches the owner at 0 on a normal
day and at most 2 a week.

## Designer's calls and assumptions

- **The feed pulls, and no contact point pushes.** boxxy's server serves only its RPC and MCP
  routes, and a feed is the plugin shape hq already uses for red-main. A webhook relay would need
  its own route, its own auth and its own dedupe, and a missed push is lost, where the next pull
  finds the alert again.
- **The rule definition lives in TypeScript, and the Prometheus rule file is generated from it.**
  The repo's promtool and bats tests keep running against the same expressions, and a rule has one
  copy.
- **The watcher reads Grafana with its own token,** delivered from 1Password as its Prometheus
  check's token is today.
- **Assumes Grafana 13.2.3's alert list API takes the `active`, `silenced`, `inhibited` and `filter`
  parameters of the Alertmanager v2 API.** Grafana documents its alert list as Alertmanager
  compatible. Before building the feed, the builder silences a test alert and checks that the
  filtered call leaves it out. When it doesn't, the feed reads the silences too and drops each alert
  they match.
- **Assumes `@pulumiverse/grafana` 2.46.0 manages Grafana 13 rule groups, folders, contact points
  and notification policies.** The infra program already uses it for its provider. Before step 2,
  the builder applies one rule group to a local Grafana 13.2.3 and checks that a second preview
  shows no change.
- **Assumes the host's drift check reports a hand edit to a Grafana resource.** It skips only Onidel
  and Kubernetes resources. The builder edits a test rule through Grafana's API and checks that
  `bun run drift` reports it. When it doesn't, the builder adds the Grafana resources to the check.
- **Assumes an item that waits on a message reaches Stu.** Stu runs `boxxy item watch --awaiting`.
  The builder checks that a bug item whose agent asks the owner a question shows there. When it
  doesn't, step 5 waits, and the stu watcher keeps carrying `agent` alerts.

## Accepted risks

- **While the PC is off or asleep, nobody hears a dead VM.** It reaches the owner, who sees it when
  the PC wakes: the watcher's first run sends Stu the fault. Stu runs only on the PC too, so no
  agent could act sooner.
- **A stopped watcher timer is silent.** It reaches Stu, who checks the timer's last run when a
  session starts, and starts it again.
- **A rule that fires on noise spends boxxy runs until the next review.** The source's limit of 3
  live items per alert name caps each rule, and the monthly review deletes the rule.

## Builder decides

- The names of the builders, the feed's files and the item body's wording.
- How `defineRule` splits `query` and `condition` into Grafana's query and threshold steps.
- How the feed pages and retries a failed read.
- The test layout of the rule cases.

## Out of scope

- Paging the owner by phone. The owner hears through Stu.
- Grafana's own notification grouping, repeat timing and templates. No contact point posts.
