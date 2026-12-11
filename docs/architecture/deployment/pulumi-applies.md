# Production Pulumi applies

The `release` job in `Main` applies eligible changes to the `prod` stack after the applicable checks
for a push to `main` pass. It checks production against the last deployed revision so the
candidate's intended changes cannot mask existing drift. The guard can hold a plan for a failed
baseline drift check or a protected change. After the apply and a clean drift check, the job
advances `deployed/prod` so the next release checks against that revision.

```mermaid
flowchart TD
  Push["Checked push to main"] --> Inputs{"Candidate needs an apply?"}
  Inputs -->|No| Skip["Keep deployed/prod"]
  Inputs -->|Yes| Lease["Take the prod lease"]
  Lease --> Baseline["Drift check from deployed/prod"]
  Baseline --> Guard{"Candidate preview and plan guard"}
  Guard -->|Held| Hold["Owner review"]
  Guard -->|Passed| Apply["Refresh state and apply candidate"]
  Apply --> Check["Drift check from candidate"]
  Check -->|Clean| Tag["Advance deployed/prod"]
```

The stack is Pulumi's set of managed resources and their recorded state. A drift check compares live
resources with recorded state or with the configuration at a Git revision. A plan is the preview's
report of proposed operations. The prod lease is a Kubernetes record that lets one caller at a time
work with the stack.

The release applies the inputs at the tested commit, including the images described in
[Release pins](release-pins.md).

## The deployed revision

The release job fetches `deployed/prod` when its turn in the queue comes so it can skip any
candidate covered by the tag. Compare the candidate's Pulumi inputs with those at the tag so a later
release can apply changes a previous run held or failed to apply. If the inputs match, the job keeps
the tag in place. The job stops if it cannot resolve the tag, the candidate is off `main`, or the
tag and candidate have diverged.

Move the tag only forward in Git history during an automated release. A failed apply can leave some
resources changed. If the apply succeeds and the drift check or tag move fails, the tag can still
point to the previous revision. Verify the live revision before correcting the tag. The job moves
the tag before checking nixie's API and running its doctor, so either check can fail after the tag
advances.

## The plan guard

`bun run ci:check-prod-plan` allows routine creates and updates, plus reads, refreshes and unchanged
resources. It holds creates and updates to the tailnet policy, the VM and cloud firewall, Cloudflare
tunnel configurations, DNS records and Cloudflare Access applications, policies and identity
providers. Have the owner review those changes because they can change who can reach production or
cut off access. Have the owner review the Tailscale `Acl` diff before a manual apply because the
`Acl` writes the whole policy.

The guard holds deletes and operations outside its allowlist, including unknown operations. It
accepts a Secret or ConfigMap `replace` step if the old and new names differ and only data paths
trigger the replacement. A workload can switch to the new object while the old one still exists.
Have the owner review replacements of fixed-name objects. Use `deleteBeforeReplace` so Pulumi can
reuse the name. Get a review before changing the data in nixie's backup ConfigMap because the
restore job uses a fixed name for it.

Check both the steps and the totals because the summary can include an operation absent from the
steps. The guard holds plans with a missing step list, missing operations or URNs, or Pulumi's
possible corruption flag. The job fails without deciding whether to apply if it cannot read the
preview or the preview fails. If the guard holds a plan, the job reports the reasons and candidate
revision without exposing resource state. It then tries to clean up and send a Discord alert before
failing.

## Drift on either side of the apply

`bun run drift` runs a refreshed preview that expects zero changes. The job uses the tagged program
and its dependencies for the first check. Even if that check fails, the job previews the candidate
so the owner can see the proposed changes. Wait for the guard to pass before running the refresh
that writes state, so the baseline check can see any live changes. The job uses the JSON preview to
decide whether to proceed. If it proceeds, the job runs `pulumi up --skip-preview` against refreshed
state without passing a saved plan.

After the apply, the job checks for drift with the candidate program and advances the tag only if
that check passes. The job retries selected transient failures on previews and refreshes. Keep the
apply outside that retry loop because it may have changed resources before failing.

The host timer runs `pulumi refresh --preview-only --expect-no-changes` against recorded state
without evaluating the program. It uses read credentials for the state backend and skips Onidel and
Kubernetes resources because refreshing them would use the full-account key and admin kubeconfig
recorded for those providers. The timer reports detected drift separately from check failures, such
as a failure to take the lease.

## The prod lease and the Pulumi update lock

The release job and host timer use the `cloud-prod-state` Lease in `kube-system` so the timer cannot
run during automated applies. Hold the lease for the release through both drift checks, the tag move
and the nixie checks. The job and timer limit how long they wait for the lease. They check the
version when changing the Lease so a caller releasing it late cannot clear another caller's lease.
If a holder disappears, its lease can expire. A rerun can reclaim its lease by run ID.

Pulumi keeps a separate lock on state writes. A stopped refresh or apply can leave that lock behind
after the Kubernetes lease expires. During cleanup, the job calls `pulumi cancel` only if the
refresh or apply step was cancelled and the lease check finds that run, even after expiry. After a
failed write, the job leaves the lock alone because another writer may own it. If the runner
disappears before cleanup, the owner can clear the abandoned update with
`bun run ops:cancel-prod-lock`.

Both `bun run ops:up` and `bun run ops:cancel-prod-lock` check GitHub for unfinished `Main` push
runs. The manual commands take no Kubernetes lease. Keep the owner's drift checks and preview around
a manual apply because the manual commands depend on the owner for those checks and leave the tag in
place.
