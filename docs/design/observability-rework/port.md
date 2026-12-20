# Port

Each existing rule and sender gets one verdict against the five tests in the
[observability-design skill](https://github.com/zgeoff/skills/tree/main/skills/observability-design):
keep, rewrite or delete. Only what survives moves to Grafana. A rule in `alert-path` carries no
`acts`, shown as —. Each kept or rewritten rule becomes a
[rule definition](./alerting.md#the-rule-definition) with the `acts` value below. The hours fired
are from Prometheus's `ALERTS` series over the 30 days to 2026-12-20.

## cloud's own rules

| Rule                                                                                                        | Fired | Verdict | `acts`     | Why, and the change                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------- | ----- | ------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ImpdLocalHealthDown`                                                                                       | 682 h | keep    | `agent`    | It fired all month while `ImpHealthUnreachable` passed, so the loopback check is broken. Fix the check in step 1. The rule stays as the cause beside the tailnet probe.                                                                                                                                                                   |
| `ImpdLocalHealthStale`                                                                                      | 0 h   | keep    | `agent`    | The missing-data rule for the impd timer.                                                                                                                                                                                                                                                                                                 |
| `HostBehindLatestBuild`                                                                                     | 178 h | rewrite | `agent`    | Its first step reads the last `switch-host` run, and the agent asks the owner when the switch is held. Set `for` to `15m`.                                                                                                                                                                                                                |
| `HostBuildLagStale`                                                                                         | 193 h | keep    | `agent`    | It fires now because the lag check stopped reporting. Fix the timer in step 1.                                                                                                                                                                                                                                                            |
| `AgentImageBuildFailed`                                                                                     | 67 h  | rewrite | `agent`    | It fires once per failed commit and clears only when a person deletes a record file. Replace it with `AgentImageStale`: the newest commit that changes `images/agent` has had no good build for 2 hours. The host's agent image build writes the commit time of the newest such commit and of its last good build to the textfile folder. |
| `BoxxySkillsStale`                                                                                          | 0 h   | keep    | `agent`    | A freshness rule against the timer's 10-minute schedule.                                                                                                                                                                                                                                                                                  |
| `TargetDown`                                                                                                | 0 h   | keep    | `agent`    | The missing-data rule for every scrape target.                                                                                                                                                                                                                                                                                            |
| `CloudflaredNoConnections`                                                                                  | 0 h   | keep    | `agent`    | A symptom: nothing public reaches the cluster.                                                                                                                                                                                                                                                                                            |
| `ATCDaemonUnreachable`                                                                                      | 6 h   | rewrite | per daemon | Build one rule per daemon, named `ATCDaemonUnreachable` and the daemon's name in PascalCase. In step 4, rename the daemon input `alertSeverity` to `acts`: `critical` becomes `agent`, and `warning`, a PC that sleeps, becomes `none`.                                                                                                   |
| `ImpHealthUnreachable`                                                                                      | 0 h   | keep    | `agent`    | A symptom: clients can't reach impd.                                                                                                                                                                                                                                                                                                      |
| `NixieTurnsFailing`                                                                                         | 4 h   | keep    | `agent`    | A symptom: nixie's turns fail.                                                                                                                                                                                                                                                                                                            |
| `NixieDegraded`                                                                                             | 0 h   | keep    | `agent`    |                                                                                                                                                                                                                                                                                                                                           |
| `NixieDefinitionsStale`                                                                                     | 0 h   | keep    | `agent`    |                                                                                                                                                                                                                                                                                                                                           |
| `ContainerOOMKilled`                                                                                        | 1 h   | rewrite | `agent`    | It fires for 10 minutes per kill, so a container killed every night files a new item every night. Group by workload, and fire while the workload has had a kill in the last 24 hours.                                                                                                                                                     |
| `NodeMemoryMajorPagesFaults`                                                                                | 0 h   | keep    | `none`     | A cause with no single fix. The symptom rules on nixie and imp carry the alert.                                                                                                                                                                                                                                                           |
| `ATCGatewayOwnerSignedIn`, `ATCGatewaySignInStarted`, `ATCGatewayConsentAllowed`, `ATCGatewayConsentDenied` | 0 h   | keep    | `none`     | Audit events. In step 2, add a dashboard in `security` that shows them.                                                                                                                                                                                                                                                                   |
| `ATCGatewayOwnerAuthFailed`, `ATCGatewaySignInRateLimited`                                                  | 0 h   | keep    | `owner`    | Only the owner knows whether the attempt was his.                                                                                                                                                                                                                                                                                         |
| `ATCGatewayInvalidSignInRequests`                                                                           | 0 h   | keep    | `none`     | Requests from the open internet. A dashboard shows the rate.                                                                                                                                                                                                                                                                              |
| `ATCGatewaySecurityEventsSuppressed`, `ATCGatewayUnrecognizedSecurityEvents`                                | 0 h   | keep    | `agent`    | A gap in the event pipeline, which an agent can fix.                                                                                                                                                                                                                                                                                      |

## The chart's default rules

kube-prometheus-stack loads about 140 rules in 18 groups. Switch them all off with
`defaultRules.create: false`, and port only these:

| Chart rule                                                                                                    | Verdict | `acts`  | The rule in Grafana                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------- | ------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KubeJobFailed` (730 h, from one failed `pepys-backup` run)                                                   | rewrite | `agent` | `CronJobStale`: each CronJob's last success is older than 1.5 times its schedule interval, unless it is suspended. [Alerting](./alerting.md#the-rule-definition) shows it in full. |
| `KubePodCrashLooping`, `KubePodNotReady`, `KubeDeploymentReplicasMismatch`, `KubeStatefulSetReplicasMismatch` | rewrite | `agent` | `WorkloadUnavailable`: a Deployment or StatefulSet has had fewer ready replicas than it wants for 15 minutes, one alert per workload.                                              |
| `KubePersistentVolumeFillingUp`, `NodeFilesystemSpaceFillingUp`, `NodeFilesystemAlmostOutOfSpace`             | rewrite | `agent` | `VolumeFillingUp`: under 10% free, or full within 4 days at the rate of the last 6 hours.                                                                                          |
| `KubeClientCertificateExpiration`, `KubeletClientCertificateExpiration`, `KubeletServerCertificateExpiration` | rewrite | `agent` | `CertificateExpiresSoon`: under 14 days left.                                                                                                                                      |
| `NodeSystemdServiceFailed`                                                                                    | keep    | `agent` | One alert per failed host unit, so a host timer that fails before it writes its metric still alerts.                                                                               |
| `NodeClockNotSynchronising`                                                                                   | keep    | `agent` |                                                                                                                                                                                    |
| `PrometheusRuleFailures`, `PrometheusNotIngestingSamples`, `PrometheusTSDBCompactionsFailing`                 | rewrite | —       | `PrometheusUnhealthy`, in `alert-path`.                                                                                                                                            |
| `PrometheusScrapeSampleLimitHit`                                                                              | keep    | `agent` | Paired with the per-target sample limit.                                                                                                                                           |
| `Watchdog`                                                                                                    | rewrite | —       | `Heartbeat`, in `alert-path`.                                                                                                                                                      |

Delete every other default rule: the Alertmanager, operator and config reloader rules go with
Alertmanager, and k3s runs no HPA, quota or second node for the rest to watch. Delete
`NodeCPUHighUsage` and `NodeSystemSaturation` too. Each is a cause with no first step, and the
symptom rules catch what high CPU breaks.

## Rules added

| Rule                    | Folder       | `acts`  | Fires when                                                                          |
| ----------------------- | ------------ | ------- | ----------------------------------------------------------------------------------- |
| `Heartbeat`             | `alert-path` | —       | always                                                                              |
| `PrometheusUnreachable` | `alert-path` | —       | Grafana's query of Prometheus fails for 5 minutes                                   |
| `BoxxyDown`             | `alert-path` | —       | boxxy's StatefulSet has had no ready replica for 5 minutes, from kube-state-metrics |
| `HostDriftCheckStale`   | `host`       | `agent` | the scheduled drift check's last completed run is older than 1.5 times its interval |
| `HostDriftFound`        | `host`       | `agent` | the last drift check found drift                                                    |
| `HostSwitchFailed`      | `host`       | `agent` | the host's last failed activation is newer than its last good one                   |
| `BugsinkDown`           | `services`   | `agent` | Bugsink fails its probe for 5 minutes                                               |
| `VersUnreachable`       | `services`   | `agent` | the probe of vers's public health route fails for 10 minutes                        |

The drift check and the switch's failure unit write their outcome and its time to node-exporter's
textfile folder, as the other host timers do, in place of their Discord posts. Their three rules,
and `AgentImageStale` with the agent image build's two new textfile metrics, land with that host
change in step 4. `AgentImageBuildFailed` keeps running in Alertmanager until then. `BugsinkDown`
lands in step 7 and `VersUnreachable` in step 8, with their probes. Every other rule in this doc
lands in step 2.

## Senders

| Sender today                                                    | Where it ends up                                                                                                  |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| cloud's Alertmanager                                            | removed in step 4; its kept rules run in Grafana                                                                  |
| cloud's `Main` posts: apply failed, check failed, switch failed | removed; the run fails, and the red-main source files a bug item                                                  |
| cloud's `Main` posts: apply held, switch held, host behind      | removed; a held run fails its job, so red-main files an item, and its agent asks the owner through the item       |
| the host's scheduled drift check                                | the textfile metric and the two host rules above                                                                  |
| the host switch's failure unit                                  | the textfile metric and `HostSwitchFailed`                                                                        |
| the Cloudflare health-check Worker                              | retired in step 4, with its R2 state; the stu watcher's `public-gateway` check probes the same route from outside |
| vers's CI posts (main failed, infra held, retention failed)     | removed in step 8; red-main covers `main`, and step 6 widens it to scheduled workflows                            |
| vers's Axiom notifier                                           | removed in step 8 with the Axiom monitors                                                                         |
| vers's Bugsink                                                  | replaced by the cluster's Bugsink, whose feed files bug items, as [Errors and vers](./errors-and-vers.md) says    |

## Designer's calls and assumptions

- **A held `Main` run fails its job.** Today a held apply ends green and posts to Discord. With the
  post gone, red-main sees only a failed run, so a hold has to fail the job to reach anyone. The
  job's log names the hold and the action it waits on.
- **Assumes red-main sees cloud's and vers's `main` runs.** Both are in hq's managed repo list, and
  the pepys feed filters by its own list of repos. Before step 4, the builder checks that the feed's
  list holds both. When it doesn't, the builder adds them before removing a post.
