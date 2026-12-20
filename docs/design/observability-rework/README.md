# Observability rework

geoff.cloud raises about 170 alert rules and eight senders that post to Discord, which the owner
doesn't read. Over 30 days (measured 2026-12), one critical rule fired the whole month while the
service it watched was healthy, a failed backup job fired for 730 hours, and a build rule fired once
for each past commit. This design rebuilds alerting on the
[observability-design](https://github.com/zgeoff/skills/tree/main/skills/observability-design)
rules. Grafana evaluates every rule, and each rule names who acts on it. An agent hears every alert
first: boxxy for a fault an agent can fix, and Stu for one that needs the owner. Bugsink moves into
the cluster as every project's error tracker, and vers moves onto this stack.

## Shape

```mermaid
flowchart LR
  sources[metrics, host timers, probes] --> prom[Prometheus]
  prom --> grafana[Grafana alerting]
  grafana -->|"acts=agent"| feed[hq alert feed]
  feed --> boxxy[boxxy item]
  bugsink[Bugsink] -->|"new or regressed issue"| feed
  grafana -->|"acts=owner, alert path, heartbeat"| watcher[stu watcher on the PC]
  watcher -->|"atc message"| stu[Stu]
  boxxy -->|"item waits on the owner"| stu
  stu --> owner[the owner]
```

## Parts

| Doc                                     | Covers                                                                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| [Alerting](./alerting.md)               | the rule definition and its labels, Grafana alerting, the hq alert feed, the stu watcher's checks, the heartbeat and the monthly review |
| [Port](./port.md)                       | the grade of each rule and each sender that exists today, and the rules added                                                           |
| [Errors and vers](./errors-and-vers.md) | Bugsink in the cluster, its feed into boxxy, and the move of vers with its teardown                                                     |

## Steps

Each step is one pull request, or one per repo, that leaves alerting working. Build them in order. A
step marked **owner** waits until the owner names each target, because an auto-mode rule blocks the
action until he does.

1. **Fix the faults the grade found.** The impd loopback check reports down while impd answers over
   the tailnet. The pepys backup job fails each night. The pepys host container keeps getting
   OOM-killed. The host build lag check stopped reporting. These are defects, and each becomes a
   boxxy item now, ahead of the port, so that the port starts from a quiet cluster.
2. **Rules in Grafana, delivering nowhere** (cloud). Add the rule definition, the folders, every
   rule that [Port](./port.md) keeps or adds, the heartbeat rule and the rule tests. No contact
   point posts outside the cluster yet, and Alertmanager keeps posting to Discord.
3. **The stu watcher reads Grafana** (stu). Replace its Prometheus check with the Grafana check in
   [The stu watcher](./alerting.md#the-stu-watcher), add the public gateway probe, and start its
   timer again. Until step 5, the watcher sends Stu every alert labelled `agent` or `owner`, and Stu
   files the `agent` ones in boxxy by hand.
4. **Cut over** (cloud). Switch off Alertmanager, the chart's default rules and the `PrometheusRule`
   objects. Remove every Discord post that [Port](./port.md#senders) lists for cloud, and retire the
   Cloudflare health-check Worker.
5. **Alerts become boxxy items** (hq, then cloud). Add the hq alert feed plugin and its source, give
   boxxy a Grafana token and the egress to reach Grafana, and drop `agent` from the watcher's
   filter. Build this step only once the owner settles the first [open question](#open-questions).
6. **The monthly review and scheduled workflows** (hq). Add the review source, and widen the
   red-main source to every workflow that fails on `main` or on a schedule.
7. **Bugsink in the cluster** (cloud, then hq). Deploy Bugsink, its public ingest route and its
   backups, and add its feed to the hq plugin.
8. **vers onto the stack** (vers, cloud, **owner**). Point vers's error reporting at the cluster's
   Bugsink, add the vers probe rule, stop the OTLP export, and remove vers's Discord posts and its
   Axiom monitors.
9. **Take down vers's observability** (**owner**). Remove each item in
   [Teardown](./errors-and-vers.md#teardown) once the owner names it.
10. **Close out** (cloud). Rewrite the
    [health and alerts](../../architecture/operations/health-and-alerts.md) architecture doc, write
    the decision records, add the `project-observability-design` skill, and delete this design.

## Decisions

- **The owner is never the first to hear an alert.** Agents hear every alert first and get it fixed.
  Only what needs his decision, authority or hands reaches him, and the count of those stays near
  zero on a normal day.
- **vers moves its errors and one probe, and nothing else, while it is paused.** vers's apps send
  errors to the cluster's Bugsink, and one rule watches a probe of vers's public health route. Its
  OTLP export stops, its logs stay in Fly's own log store, and its Axiom setup goes. Moving its
  traces, logs and metrics waits until vers resumes. A push-based OTLP ingest is worth designing
  only once a second project needs one.

## Designer's calls and assumptions

- **Grafana alerting replaces Alertmanager.** Grafana 13 reads Loki as well as Prometheus, keeps its
  silences on its persistent volume, and has inhibition. The Pulumi Grafana provider already runs in
  this repo. The in-cluster Alertmanager loses its silences with each pod, and nobody chose it over
  Grafana for a reason. Keeping Alertmanager as the only router would keep Prometheus rules
  evaluating while Grafana is down. On one node, Prometheus and Grafana fail together, and the stu
  watcher reports a dead Grafana from outside.
- **The stu watcher is the observer outside the cluster.** boxxy, Grafana and the atc gateway all
  run on the one VM, so nothing on it can report the VM's death. The watcher runs on the owner's PC,
  which is where Stu runs, and it reaches Stu over the local atc daemon while the VM is down. The
  Cloudflare Worker could probe from outside too, but its only path to anyone is a Discord post, and
  nothing it could reach is up while the VM is down.
- **Alerts reach agents by pull.** The hq feed and the stu watcher read Grafana's alert list,
  filtered by labels. No contact point posts anywhere, and boxxy needs no inbound route. A silence
  or an inhibition hides the alert from both readers, because the filter drops silenced and
  inhibited alerts.

## Open questions

- **For the owner: does an `agent` alert become a boxxy item directly, through the hq alert feed?**
  The lean is yes: Stu then hears only what boxxy can't fix. The cost is boxxy runs spent on a rule
  that fires on noise, which [The monthly review](./alerting.md#the-monthly-review) measures. Until
  he decides, the stu watcher sends every `agent` alert to Stu, who files it by hand, and step 5
  waits.
