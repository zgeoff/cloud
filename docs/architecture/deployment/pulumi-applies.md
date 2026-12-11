# Production Pulumi applies

The `release` job in `Main` applies eligible changes to the `prod` stack after the applicable checks for a push to `main` pass. It checks production against the last deployed revision, so the candidate's intended changes cannot explain away existing drift. The guard can hold a plan for a failed baseline drift check or a protected change. After the apply and a clean drift check, the job advances `deployed/prod` to give the next release its baseline.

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

The stack is Pulumi's set of managed resources and their recorded state. A drift check compares live resources with recorded state or with what a revision declares. A plan is the preview's report of proposed operations. The prod lease is a Kubernetes record that grants one caller time to work with the stack.

The release applies the inputs at the tested commit, including the images described in [Release pins](release-pins.md).

## The deployed revision

The release job fetches `deployed/prod` after taking its turn in the release queue, so it can skip a candidate already covered by the tag. Compare Pulumi inputs against the tag so a later release can pick up changes a previous run held or failed to apply. If the compared paths match, the job keeps the tag in place. The job stops if it cannot resolve the tag, the candidate is off `main`, or the tag and candidate have diverged.

The automated tag move must go forward in Git history. A failed apply can leave some resources changed. A failed drift check or tag move after the apply can leave the tag behind a successful update. Verify the live revision before correcting the tag. The job moves the tag before checking nixie's API and running its doctor, so either check can fail after the tag advances.

## The plan guard

`bun run ci:check-prod-plan` allows routine creates and updates, plus reads, refreshes and unchanged resources. It holds creates and updates by resource type, covering the tailnet policy, the VM and cloud firewall, Cloudflare tunnel configurations, DNS records and Cloudflare Access applications, policies and identity providers. Keep those changes behind owner review because they can change who reaches production or cut off access to it. The Tailscale `Acl` writes the whole policy, so the owner reviews its diff before a manual apply.

The guard holds deletes and operations outside its allowlist, including unknown operations. It accepts a Secret or ConfigMap `replace` step with distinct old and new names and only data paths as replacement reasons. A workload can switch to the new object while the old one still exists. Keep fixed-name replacements behind review and use `deleteBeforeReplace` so creation can reuse the name. Nixie's restore job names its backup ConfigMap explicitly, so changing the data in that ConfigMap requires review.

Check both the steps and the totals because the summary can report an operation absent from the steps. The guard holds plans with a missing step list, missing operations or URNs, or Pulumi's possible corruption flag. An unreadable preview or a preview error fails the job without an apply verdict. On a hold, the job reports the reasons and candidate revision without exposing resource state, then attempts cleanup and a Discord alert before it fails.

## Drift on either side of the apply

`bun run drift` runs a refreshed preview that expects zero changes. The job uses the tagged program and its dependencies for the first check, then previews the candidate even if that check fails so the owner can see the proposed changes. Keep the state-writing refresh behind the guard so it cannot record live changes ahead of the baseline check. The job uses the JSON preview to decide whether to proceed and runs `pulumi up --skip-preview` against refreshed state without passing a saved plan.

After the apply, the job runs the check with the candidate program so the tag records a revision that passed the drift check. The job retries selected transient failures on previews and refreshes. Keep the apply outside that retry loop because it may have changed resources before failing.

The host timer runs `pulumi refresh --preview-only --expect-no-changes` against recorded state without evaluating the program. It uses read credentials for the state backend and skips Onidel and Kubernetes resources because refreshing them would use the full-account key and admin kubeconfig recorded for those providers. The timer reports detected drift separately from check failures, such as a failure to take the lease.

## The prod lease and the Pulumi update lock

The release job and host timer use the `cloud-prod-state` Lease in `kube-system` to keep the timer out during automated applies. Keep the release's hold across both drift checks, the tag move and the nixie checks. The callers limit waits for another holder and use version checks when changing the Lease, so a late release leaves a different holder's lease intact. A lease can expire if its holder disappears, and a rerun can reclaim its hold by run ID.

Pulumi keeps a separate lock on state writes. A stopped refresh or apply can leave that lock behind after the Kubernetes lease expires. The cleanup calls `pulumi cancel` only if the refresh or apply step was cancelled and the lease check finds that run, even after expiry. A failed write can have found another writer's lock, so a later cancellation leaves it alone. If the runner disappears before cleanup, the owner can clear the abandoned update with `bun run ops:cancel-prod-lock`.

Both `bun run ops:up` and `bun run ops:cancel-prod-lock` check GitHub for unfinished `Main` push runs. The manual commands take no Kubernetes lease. Preserve the owner's drift checks and preview around a manual apply because the commands alone do not provide the release job's checks or advance the tag.
