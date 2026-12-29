# Observability rework

geoff.cloud raises about 170 alert rules and eight senders that post to Discord, which the owner
doesn't read. Over 30 days (measured 2026-12), one critical rule fired the whole month while the
service it watched was healthy, a failed backup job fired for 730 hours, and a build rule fired once
for each past commit. This design rebuilds alerting on the
[observability-design](https://github.com/zgeoff/skills/tree/main/skills/observability-design)
rules. Grafana evaluates every rule, and each rule carries an `acts` label for who acts on it. Every
alert that reaches anyone reaches an agent first: boxxy for a fault an agent can fix, and Stu for
one that needs the owner. Bugsink moves into the cluster as every project's error tracker. Any
project, in the cluster or outside it, sends traces, logs and metrics into the cluster's one
Prometheus and Loki, plus Tempo, through one Alloy that checks each project's token and limits. vers
moves all of its telemetry onto this stack that way.

Four names recur. The hq alert feed is a new boxxy plugin in the hq repo that reads Grafana's firing
alerts and files each as a boxxy item. red-main is hq's existing source that files a bug when a
repo's `main` run fails. The stu watcher is the timer on the owner's PC that sends Stu faults over
atc. The alert path is everything an alert passes through to reach an agent: Prometheus, Grafana,
boxxy and the feed.

## Shape

```mermaid
flowchart LR
    sources[metrics, host timers, probes] --> prom[Prometheus]
  ingest[OTLP ingest through Alloy] --> grafana
  prom --> grafana[Grafana alerting]
  grafana -->|"agent alerts"| feed[hq alert feed]
  feed --> boxxy[boxxy item]
  bugsink[Bugsink] -->|"new or regressed issue"| feed
  grafana -->|"owner, alert-path and 6-hour agent alerts"| watcher[stu watcher on the PC]
  watcher -->|"atc message"| stu[Stu]
  boxxy -->|"item waits on the owner"| stu
  stu --> owner[the owner]
  grafana -->|"backup channel: owner alerts and AlertUnclaimed"| owner
```

## Parts

| Doc                                       | Covers                                                                                                                                  |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| [Alerting](./alerting.md)                 | the rule definition and its labels, Grafana alerting, the hq alert feed, the stu watcher's checks, the heartbeat and the monthly review |
| [Port](./port.md)                         | the verdict on each rule and each sender that exists today, and the rules added                                                         |
| [Errors and vers](./errors-and-vers.md)   | Bugsink in the cluster, its feed into boxxy, and the move of vers with its teardown                                                     |
| [Telemetry ingest](./telemetry-ingest.md) | the OTLP endpoint, each project's token and limits, Tempo, and the span and log-line counts that rules read                             |

## Steps

Build the steps in order. In step 1, Stu files boxxy items. Each later step is one pull request, or
one per repo, that leaves alerting working. A step marked **owner** waits until the owner names each
target, because an auto-mode rule blocks the action until he does.

1. **File the faults the port found.** The impd loopback check reports down while impd answers over
   the tailnet. The pepys backup job fails each night. The pepys host container keeps getting
   OOM-killed. The host build lag check stopped reporting. The Grafana MCP token sync passes the
   token to `op` as an argument, where the process list shows it. Stu files each as a boxxy item
   now, so that the port starts from a quiet cluster.
2. **Rules in Grafana, delivering nowhere** (cloud). Add the rule definition, the folders, the
   heartbeat, the rule tests, and each rule in [Port](./port.md) whose data exists today. No contact
   point posts anywhere, and Alertmanager keeps posting to Discord.
3. **The stu watcher reads Grafana** (stu). Replace its Prometheus check with the Grafana check in
   [The stu watcher](./alerting.md#the-stu-watcher), add the public gateway probe, and start its
   timer again. Until step 5, the watcher sends Stu each `owner` alert, and one summary per run of
   the `agent` alerts that started since its last run, which Stu files in boxxy by hand. That window
   departs from the owner's decision that `agent` alerts reach boxxy through the hq feed, and lasts
   only until step 5, which follows step 4 directly.
4. **Cut over** (cloud). Switch off Alertmanager, the chart's default rules and the `PrometheusRule`
   objects. Replace every cloud Discord post that [Port](./port.md#senders) lists, with the host's
   textfile metrics and their rules, and retire the Cloudflare health-check Worker. Add the owner's
   backup channel and `AlertUnclaimed`. The owner creates the channel and its webhook.
5. **Alerts become boxxy items** (hq, **owner**, then cloud, then stu). Release the hq alert feed
   plugin and its source. The owner runs the plugin's first npm publish, the one line the
   `npm-publish` skill hands him, and CI publishes every later version. Then wire it into cloud's
   boxxy install with a Grafana token, then remove the watcher's `agent` check.
6. **The monthly review and scheduled workflows** (hq). Add the review event and source, and widen
   red-main to every workflow that fails on `main` or on a schedule. Add the workflow path to
   red-main's break key, so two workflows that fail together file two items.
7. **Bugsink in the cluster** (cloud, then hq). Create the `tank/ingest` dataset with its quota,
   deploy Bugsink, its public ingest route and its backups, and add its feed to the hq plugin. The
   dataset is a host input, so merge it, and wait for the `Host` run to switch the host, before you
   merge the rest.
8. **Telemetry ingest** (cloud). Turn on Loki's tenants and check the cluster's own logs under
   `fake`, then deploy alloy-ingest with no receiver, Tempo and Prometheus's remote-write receiver,
   and add the [telemetry ingest](./telemetry-ingest.md): the Alloy receivers, the tunnel routes and
   the ingest rules. The cluster's own logs keep their tenant, so their history stays readable.
9. **vers onto the stack** (cloud, hq, vers, **owner**). Point vers's errors at the cluster's
   Bugsink and its telemetry at the ingest, port its Axiom monitors, add its probe rule, and remove
   its Discord posts and its Axiom monitors, as [Errors and vers](./errors-and-vers.md#vers) says.
10. **Take down vers's observability** (**owner**). Remove each item in
    [Teardown](./errors-and-vers.md#teardown) once the owner names it.
11. **Close out** (cloud). Rewrite the
    [health and alerts](../../architecture/operations/health-and-alerts.md) architecture doc, write
    the decision records, add the `project-observability-design` skill, and delete this design. The
    project skill records cloud's departures from the shared skill, among them the label `owner` in
    place of the skill's `person`.

## Decisions

- **The owner is never the first to hear an alert.** Agents hear every alert first and get it fixed.
  Only what needs his decision, authority or hands reaches him, and the count of those stays near
  zero on a normal day.
- **One Discord channel is the owner's backup for when Stu is offline.** It carries only `owner`
  alerts, and alert-path alerts while the owner's PC is unreachable, as
  [The owner's backup channel](./alerting.md#the-owners-backup-channel) says. Its posts count in the
  owner's budget.
- **vers moves all of its telemetry now.** Its errors go to the cluster's Bugsink, and its traces,
  logs and metrics to the cluster's stores through the telemetry ingest. Its seven Axiom monitors go
  through the same port as cloud's rules, and only the ones that pass become Grafana rules. Then its
  Axiom setup goes.
- **An `agent` alert becomes a boxxy item directly, through the hq alert feed.** The feed files one
  item per alert episode, and a cleared alert ends or tells the item, as
  [The hq alert feed](./alerting.md#the-hq-alert-feed) says. boxxy's core never names Grafana or
  alerts.
- **boxxy's agents fix through code, and get no cluster access.** A fix that only a runtime action
  makes, such as deleting a dead job or restarting a pod, goes to Stu, whose ops agent does it.
- **Tempo stores the traces.**
- **The ingest serves any project.** Each project, in the cluster or outside it, pushes to it with
  its own token, and adding one takes one cloud pull request.
- **The ingest shares cloud's one stack.** Pushed telemetry lands in the cluster's Prometheus and
  Loki, plus Tempo, and alloy-ingest is the only way in. Each project has one revocable token, a
  rate limit, a series cap and a Loki ingestion limit. The stu watcher stays the backstop when
  cluster monitoring dies. A separate stack stays possible when a project pushes real volume, as
  [Telemetry ingest](./telemetry-ingest.md#alternatives-the-owner-turned-down) says.

## Designer's calls and assumptions

- **Grafana alerting replaces Alertmanager.** Grafana keeps its silences on its persistent volume,
  where Alertmanager loses them with each pod. Grafana 13 has inhibition, and the Pulumi Grafana
  provider already runs in this repo. Alertmanager's one gain is that Prometheus rules keep
  evaluating while Grafana is down. On one node they fail together, and the stu watcher reports a
  dead Grafana from outside.
- **The stu watcher is the observer outside the cluster.** boxxy, Grafana and the atc gateway all
  run on the one VM, so nothing on it can report the VM's death. The watcher runs on the owner's PC,
  where Stu runs, and it reaches Stu over the local atc daemon while the VM is down. The Cloudflare
  Worker probes from outside too, but its only way to reach anyone is a Discord post. While the PC
  is off, nobody notices a dead VM, as [Accepted risks](./alerting.md#accepted-risks) records.
- **Alerts reach agents by pull.** The hq feed and the stu watcher read Grafana's alert list,
  filtered by labels. No contact point posts to an agent, and boxxy needs no inbound route. A
  silence or an inhibition hides the alert from both readers, because the filter drops silenced and
  inhibited alerts.
- **red-main files a bug for a held `Main` run.** The bug's agent reads the run, confirms the hold,
  and asks the owner through the item, so the owner still hears only through an agent.
