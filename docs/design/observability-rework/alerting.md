# Alerting

Grafana evaluates every alert rule, from one definition per rule in the infra program. Two readers
pull the firing alerts from Grafana. The hq alert feed files each `agent` alert as a boxxy item. The
stu watcher on the owner's PC sends Stu each `owner` alert, each alert-path alert, and each `agent`
alert that has fired for over 6 hours. The watcher also checks from outside that Grafana is alive.
An alert labelled `none` reaches nobody. One Discord channel is the owner's backup for when Stu is
offline, and it carries only `owner` alerts and `AlertUnclaimed`. Until step 5, the watcher also
sends Stu a summary of each new `agent` alert. [The steps](./README.md#steps) give the build order.

```mermaid
flowchart LR
  def[rule definition] -->|"Pulumi Grafana provider"| rules[Grafana rule groups]
  def -->|"generated rule file"| promtool[promtool test rules in CI]
  rules --> list[Grafana's alert list]
  list -->|"acts=agent"| feed[hq alert feed]
  list -->|"acts=owner, alert-path folder"| watcher[stu watcher]
  feed --> boxxy[boxxy]
  watcher --> stu[Stu]
```

## Contracts

### The rule definition

The infra observability module declares each rule once. One builder turns the list into Grafana rule
groups through the Pulumi Grafana provider. A second builder writes the same rules into a Prometheus
rule file that `promtool test rules` runs in CI.

```ts
const cronJobStale = defineRule({
  name: 'CronJobStale',
  folder: 'cluster',
  query: [
    '(',
    // late: the last success is older than 1.5 intervals
    '  (time() - kube_cronjob_status_last_successful_time - 1.5 * <interval>)',
    // never succeeded: created more than 1.5 intervals ago, with no success yet
    '  or (time() - kube_cronjob_created - 1.5 * <interval>',
    '    unless on (namespace, cronjob) kube_cronjob_status_last_successful_time)',
    // stopped: the next scheduled time passed 10 minutes ago
    '  or (time() - kube_cronjob_next_schedule_time - 600)',
    ')',
    'unless on (namespace, cronjob) kube_cronjob_spec_suspend == 1',
    // <interval> is (kube_cronjob_next_schedule_time - kube_cronjob_status_last_schedule_time)
  ].join(' '),
  threshold: { op: '>', value: 0 },
  for: '10m',
  noData: 'ok',
  acts: 'agent',
  repo: 'zgeoff/cloud',
  target: "each CronJob succeeds within 1.5 times its schedule's interval",
  summary: '{{ $labels.namespace }}/{{ $labels.cronjob }} is {{ humanizeDuration $value }} late',
  impact: 'The work this CronJob does, such as a backup or a sync, has stopped landing.',
  firstStep:
    "Read the logs of the CronJob's last failed job, fix the cause, and run the job again.",
  dashboard: 'Cluster / CronJobs / Last success',
  logQuery: '{namespace="{{ $labels.namespace }}", job=~"{{ $labels.cronjob }}-.*"}',
  clears: 'A run of the CronJob succeeds.',
  ownerIf: 'The fix needs a credential or a quota that only the owner holds.',
});
// → GrafanaRule, which buildGrafanaRuleGroups and buildPrometheusRuleFile both take
```

```ts
// infra observability module; the name is the builder's, beside the existing PrometheusRule types
type GrafanaRule = WatchedRule | AlertPathRule;

interface WatchedRule extends RuleBase {
  folder: 'cluster' | 'host' | 'services' | 'security';
  acts: 'agent' | 'owner' | 'none';
  repo?: string; // the repo the fix goes in, as owner/name; required when acts is 'agent'
}

interface AlertPathRule extends RuleBase {
  folder: 'alert-path'; // read by the stu watcher only; carries no acts label
}

interface RuleBase {
  name: string; // PascalCase, unique across every folder
  query: string; // PromQL over the Prometheus datasource
  threshold: { op: '>' | '<' | '==' | '!='; value: number }; // Grafana's threshold step
  for: string; // '0m' to '15m'; '0m' only with eventCount
  eventCount?: true; // the query counts events over a range window, such as increase(x[5m]), and clears as it rolls
  noData: 'alerting' | 'ok'; // 'alerting' only on a rule that watches for missing data
  target: string; // the written target or declared schedule the threshold comes from
  // the item's text renders from these, as the observability-design skill's example shows
  summary: string; // the item's title: the symptom with its number, never the rule name
  impact: string; // what missed its target, and what is at risk
  firstStep: string; // what to do first; never empty
  dashboard: string; // the panel, as folder / dashboard / panel
  logQuery?: string; // LogQL for the evidence; required unless the fault has no logs
  clears: string; // the condition that ends the episode
  ownerIf?: string; // the case that needs the owner's authority or hands; required on 'owner'
  runbook?: string; // a link into docs/runbooks
}
```

Grafana stores `acts` and `repo` as labels on a watched rule, and every text field as an annotation,
so both readers get them with each alert. Grafana adds the folder as its own `grafana_folder` label.

### Folders

| Folder       | Holds                                                                                                                          | Read by                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| `cluster`    | k3s workloads, CronJobs, volumes, certificates, scrape targets                                                                 | the reader its `acts` label names |
| `host`       | the host timers, imp, the drift check, host switches                                                                           | the reader its `acts` label names |
| `services`   | nixie, boxxy's own work, pepys, atc, files, Bugsink, and project probes                                                        | the reader its `acts` label names |
| `security`   | the atc gateway's sign-in events                                                                                               | the reader its `acts` label names |
| `alert-path` | `Heartbeat`, `PrometheusUnhealthy`, `PrometheusUnreachable`, `BoxxyDown`, `AlertFeedStale`, `ErrorFeedStale`, `AlertUnclaimed` | the stu watcher                   |

`alert-path` holds the rules whose fault stops an `agent` alert reaching boxxy, plus the heartbeat.
Its rules carry no `acts` label, so the hq feed's filter never selects them, and an alert about a
boxxy fault never needs boxxy to deliver it.

### The hq alert feed

The hq plugin `@zgeoff/boxxy-alert-feed` declares the event, and its server part runs one feed that
reads Grafana's alert list every minute. hq's deployment declares the source that files the items,
as it declares red-main. boxxy's core gains nothing. The plugin ships in an hq release, and cloud's
boxxy install then wires its server part, as it wires the pepys feed's.

```ts
// hq plugins/alert-feed, in the shape of the pepys feed's event
export const alertFiring = {
  kind: 'event',
  name: 'alert-firing',
  payload: z.object({
    alertname: z.string(),
    fingerprint: z.string(), // Grafana's fingerprint of the alert's labels
    startsAt: z.string(), // ISO time the alert began firing, after its pending period
    repo: z.string(),
    summary: z.string(),
    impact: z.string(),
    firstStep: z.string(),
    dashboard: z.string(),
    logQuery: z.string().optional(),
    clears: z.string(),
    ownerIf: z.string().optional(),
    service: z.string().optional(), // the `service` label, for the build info line
    target: z.string(),
    labels: z.record(z.string()), // every label, for the item body
    generatorURL: z.string(), // the rule in Grafana, over the tailnet
  }),
} as const;
```

```ts
// hq deployment, beside red-main
export const alertFiringSource = defineSource({
  name: 'alert-firing',
  on: alertFiring,
  file: (fired) => [
    {
      // one item per alert instance and episode
      key: alertKey(fired.payload), // alert/<alertname>/<fingerprint>/<startsAt>
      type: 'bug',
      title: `${fired.payload.alertname}: ${fired.payload.summary}`,
      body: renderAlertBody(fired.payload),
      fields: { repo: fired.payload.repo, acceptance: [alertAcceptance] },
    },
  ],
});
```

```http
GET /api/alertmanager/grafana/api/v2/alerts?active=true&silenced=false&inhibited=false&filter=acts%3D%22agent%22
Authorization: Bearer <boxxy's Grafana token>

200 [{ "labels": { "alertname": "CronJobStale", "acts": "agent", "repo": "zgeoff/cloud", ... },
       "annotations": { "summary": "...", "firstStep": "...", "target": "..." },
       "fingerprint": "6f2c...", "startsAt": "2026-12-20T04:10:00Z", ... }]
```

boxxy's dispatch files nothing under a key its store already holds, open or ended, and `fired.live`
holds the keys of this source's open items. So the feed sends every firing alert on every read, and
only a new alert instance, or one that fires again with a new `startsAt`, files an item. Grafana's
fingerprint names the instance, so two instances of one rule file two items. `renderAlertBody`
renders the item's text in hq from the rule's fields, line by line, as red-main's body is rendered:

```text
<summary>
Acts: agent · Since: <startsAt> · Still firing
What's wrong: <impact>
First step: <firstStep>
Evidence: <dashboard, as a link> · <logQuery, as a link to Grafana Explore>
Changed recently: <service>'s version and start time, from its build info gauge
Clears when: <clears>
Needs the owner only if: <ownerIf>
```

The renderer leaves out a line whose field is empty, and the Changed recently line when the alert
has no `service` label. It quotes every rendered label value as data.

When an alert that filed an open item stops firing, the feed ends or tells the item through boxxy's
own procedures, which name no alert:

- When no run of the item has started, the feed calls `item.close` on it.
- When a run has started, the feed calls `item.send` with an `alert-cleared` message, which hq's bug
  flow awaits. The flow's agent checks whether its fix caused the clear, and ends the item or keeps
  working.

The item's agent fixes the fault in a pull request wherever the cause lives in code. boxxy's agents
get no cluster access. When only a runtime action fixes the fault, such as deleting a dead job or
restarting a pod, the agent asks Stu through the item, and Stu has an ops agent do it.

### The stu watcher

The watcher in the stu repo keeps its shape: a timer once a minute, a stable key per fault, one
message when a fault opens and one when it clears, sent over the local atc daemon. Its checks become
these, and the Axiom check goes with vers's teardown.

| Check            | Kind              | Opens a fault when                                                                                                                                               |
| ---------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`           | `alerts-grafana`  | an `alert-path` alert other than `Heartbeat` fires                                                                                                               |
| `owner`          | `alerts-grafana`  | an `acts="owner"` alert fires                                                                                                                                    |
| `agent-backstop` | `alerts-grafana`  | an `acts="agent"` alert has fired for over 6 hours                                                                                                               |
| `agent`          | `alerts-grafana`  | an `acts="agent"` alert started since the last run; one summary per run lists them all; runs from step 3, removed in step 5                                      |
| `heartbeat`      | `alerts-grafana`  | Grafana doesn't answer, its list holds no firing `Heartbeat` alert, or that alert's `scrapedAt` is more than 5 minutes old                                       |
| `public-gateway` | `http`            | the atc gateway's public metadata route fails from the PC, through Cloudflare                                                                                    |
| `claude-quota`   | `quota-anthropic` | a Claude account slot passes its weekly limit, as today                                                                                                          |
| `missed`         | `alerts-grafana`  | Grafana's state history since the watcher's last run holds an `owner` or `alert-path` episode that fired and cleared, such as one that passed while the PC slept |

The `agent-backstop` check reaches Stu when the hq feed has stopped, when boxxy has stopped filing,
and when an item ended while its alert still fires. Grafana keeps its state history in its
annotations, so the `missed` check reads episodes from while the PC slept on its first run after the
PC wakes.

### The owner's backup channel

One Grafana contact point posts to one Discord channel. It is the only contact point that delivers,
and two notification policies route to it:

| Policy matches               | Waits before the first post | Why                                                                   |
| ---------------------------- | --------------------------- | --------------------------------------------------------------------- |
| `acts="owner"`               | 30 minutes                  | Stu hears it within a minute through the watcher, and tells the owner |
| `alertname="AlertUnclaimed"` | none                        | the rule already waited for an agent                                  |

`AlertUnclaimed` fires, in the `alert-path` folder, for an `agent` alert that has fired for 30
minutes with no agent holding it. Until step 5, an agent holds it once the watcher has delivered it
to Stu, so the rule fires while the PC's atc daemon has been unreachable for those 30 minutes. From
step 5, an agent holds it once the hq feed has logged an item for its alert name since it started.
It also fires for an `alert-path` alert other than `Heartbeat` that fires while the PC's atc daemon
is unreachable. No `agent`, `none` or `Heartbeat` alert posts to the channel on its own.

## Constraints

- Every rule passes the five tests in the
  [observability-design skill](https://github.com/zgeoff/skills/tree/main/skills/observability-design).
  A ported rule's answers are its row in [Port](./port.md). Record a new rule's answers in its pull
  request.
- `defineRule` refuses a rule with an empty `summary`, `impact`, `firstStep`, `dashboard`, `clears`
  or `target`, an `owner` rule with no `ownerIf`, a `summary` that holds the rule's name, a `for`
  over `15m`, a `for` of `0m` without `eventCount`, and an `agent` rule with no `repo`.
- `CronJobStale`'s promtool cases cover a first run that fails, a missed run and a suspended job.
- Every rule has a `promtool test rules` case that fires it and one that clears it, except
  `Heartbeat`, which has only a firing case, and `PrometheusUnreachable`, which the builder checks
  by hand in step 2 against a local Grafana with Prometheus stopped. The cases test the query, the
  threshold and the `for`. They don't test Grafana's no-data or error settings, so in step 2 the
  builder applies the rule groups to a local Grafana 13.2.3 and records in the pull request that
  each rule evaluates.
- Each rule lands in the step that creates its data: a rule over a textfile metric lands with the
  host change that writes it, and a probe rule lands with its probe.
- Every scrape target, host timer and probe has a rule that fires on its missing data. Each such
  rule writes the absence into its query, such as an `absent()` branch or a stale timestamp, so
  promtool can fire it, and also sets `noData: 'alerting'`. Every other rule sets `noData: 'ok'`, so
  a silent target raises one alert.
- `Heartbeat` fires always and is never silenced. Its query is the newest sample time of the
  cluster's node-exporter scrape, and its `scrapedAt` annotation carries that value, which Grafana
  renders again at each evaluation. When evaluation stalls or the scrape goes stale, the annotation
  stops advancing.
- Only the owner's backup contact point posts, and only for the two policies in
  [The owner's backup channel](#the-owners-backup-channel). Grafana refuses a mute timing on the
  default policy, so a last child policy matches every other alert, stops there, and carries a mute
  timing that covers every hour of every day. Its contact point is a webhook to an address nothing
  serves.
- The Discord webhook URL comes from the 1Password `cloud-deploy` vault as a Pulumi secret, and
  never appears in the repo or a log.
- The hq feed logs one line for each item it files, with the alert name, and the cluster's Alloy
  counts it, so `AlertUnclaimed` can tell a held alert from an unheld one.
- Every rule sets the execution error state to `KeepLast`, except `PrometheusUnreachable`, which
  alerts on its error. One dead datasource raises one alert.
- Prometheus sets a sample limit on every scrape target, at twice the peak series count the builder
  measures for it, and `PrometheusScrapeSampleLimitHit` fires when a target hits it.
- The existing `PrometheusRule` objects, their tests, Alertmanager and the daemon input
  `alertSeverity` stay as they are until step 4. Until then, the daemon rules in Grafana map
  `critical` to `agent` and `warning` to `none`.
- The source files nothing for an alert while `fired.live` holds a key under
  `alert/<alertname>/<fingerprint>/`, and nothing for an alert name while it holds 3 keys under
  `alert/<alertname>/`. boxxy passes `fired.live` to every source: the keys of that source's open
  items.
- The item's title starts with its alert name, so the monthly review counts each rule's items from
  `boxxy item list`, which shows no item keys.
- The item's acceptance is that the fix is merged and deployed, and the alert has cleared in
  Grafana. The agent ends the item only when both hold.
- The hq feed logs one line after each poll of Grafana that succeeds. The cluster's Alloy counts
  that line from boxxy's pod logs, as it counts the atc sign-in lines, and `AlertFeedStale` fires
  when it has counted none for 10 minutes.
- The hq feed files an alert only once it has fired for 2 minutes past its `startsAt`, so a flap
  that clears on its own files nothing.
- The hq feed reads Grafana with a Viewer service account token, and the stu watcher reads with its
  own.
- Grafana's `server.root_url` is its tailnet URL, so each alert's `generatorURL` opens from an imp
  or the PC.
- `defineRule` refuses an `agent` rule whose `repo` is not one of the repos boxxy manages, listed in
  infra beside the rules and kept in step with hq's deployment. Label such a rule `owner`, so Stu
  hears it first and tells the owner.
- Before Grafana evaluates rules in step 2, the builder measures its memory with the rule groups
  applied to a local Grafana, and raises its 768Mi limit when the peak passes 80% of it.
- Each Grafana silence carries a reason and a link, and ends within 31 days.

## The monthly review

boxxy fires no schedule, so the hq alert feed plugin's feed delivers a `monthly-review` event on the
first of each month, from its own clock, and an hq source files one review item from it. The feed
reads each count from one place, for the month:

- each rule that fired, from Grafana's state history;
- the items each rule filed, from `boxxy item list --type bug` by the alert name that starts each
  title; the agent on the review item reads each one to count those that ended with no change;
- each silence, with its reason and end, from Grafana's silence API;
- each `owner` and `alert-path` episode, from the state history, since every one reaches Stu;
- each alert Stu brought the owner: the review item waits on a message to Stu, which answers from
  its atc message history.

The agent on the item rewrites or deletes, in a cloud pull request, each rule that two reviews in a
row found firing with nobody acting, and each rule whose silence was renewed. Keep what reaches the
owner at 0 on a normal day and at most 2 a week, counting every post to the backup channel, which
the review reads from Grafana's sent-notification counter for the Discord integration.

## Designer's calls and assumptions

- **The feed pulls, and no contact point pushes to an agent.** boxxy's server serves only its RPC
  and MCP routes, and a feed is the plugin shape hq already uses for red-main. A webhook relay would
  need its own route, its own auth and its own dedupe, and a missed push is lost, where the next
  pull finds the alert again.
- **The rule definition lives in TypeScript, and the Prometheus rule file is generated from it.**
  The repo's promtool tests keep running against the same expressions, and a rule has one copy.
- **Every rule reads Prometheus.** No rule reads Loki today: the sign-in events reach Prometheus as
  Alloy's counters. A Loki rule waits for a test harness that can fire it.
- **Assumes Grafana 13.2.3's alert list API takes the `active`, `silenced`, `inhibited` and `filter`
  parameters of the Alertmanager v2 API.** Grafana documents its alert list as Alertmanager
  compatible. Before building the feed, the builder silences a test alert and checks that the
  filtered call leaves it out. When it doesn't, the feed reads the silences too and drops each alert
  they match.
- **Assumes Grafana keeps alert state history.** The `missed` check and the monthly review read it.
  The builder checks that `[unified_alerting.state_history]` is on with the annotations backend, and
  turns it on in the chart values when it isn't.
- **Assumes a plug-in's server part can call boxxy's `item.close` and `item.send`.** A feed's
  `start` gets only `deliver`, so the plug-in reaches the procedures through boxxy's typed client,
  with a token boxxy's install gives it. The builder checks that boxxy grants such a token before
  step 5. When it doesn't, the builder files the gap in boxxy as a general ability for a source to
  end and message its own items, and until then the feed logs the cleared alert and leaves the item
  open.
- **Assumes Grafana 13 writes alert state to Prometheus.** `AlertUnclaimed` reads each `agent`
  alert's state there, as `GRAFANA_ALERTS`. The builder checks the state history's Prometheus
  backend before step 4. When it is missing, `AlertUnclaimed` covers only alert-path alerts while
  the PC's atc daemon is unreachable, and the watcher's `agent-backstop` check sends Stu each
  `agent` alert that has fired for over 6 hours.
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
- **Assumes a boxxy agent can read Grafana's alert list.** Before it ends the item, the agent checks
  that the alert has cleared. The builder checks that an agent in an imp reaches Grafana through its
  Grafana MCP. When it can't, the builder writes the item body so the agent ends the item once the
  fix deploys, and the watcher's `agent-backstop` check catches an alert that still fires.

## Accepted risks

- **While the PC is off or asleep, nobody hears a dead VM, and the response waits.** The fault
  reaches the owner when the PC wakes, because the watcher's first run reads the state history and
  sends it to Stu. Stu runs only on the PC too, so no agent could act sooner.
- **An outage that takes down the VM and ends while the PC sleeps leaves no record.** Grafana runs
  on the VM, so its state history holds nothing for the gap. It reaches nobody while it lasts, and
  the cloud has recovered by the time anyone could act. The monthly review sees it as a gap in
  Prometheus's `up` series and in boxxy's restart counts.
- **A stopped watcher timer is silent.** The fault reaches Stu, who checks the timer's last run when
  a session starts and starts the timer again.

- **A rule that fires on noise spends boxxy runs until the next review.** The source's limit of 3
  open items per alert name caps it, and the review deletes the rule.

## Builder decides

- The names of the type, the builders, the feed's files and the item body's wording.
- How the feed pages and retries a failed read.
- The test layout of the rule cases.

## Out of scope

- Paging the owner by phone. The owner hears through Stu.
- The backup channel's message template and repeat timing. The builder sets one post per alert and a
  repeat of 24 hours.
