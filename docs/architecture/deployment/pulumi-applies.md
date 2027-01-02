# Production Pulumi applies

The `release` job in `Main` applies eligible changes to the `prod` stack after the applicable checks
for a push to `main` pass. It applies the code's state over whatever the live state holds, so the
next apply overwrites drift. The guard holds a plan only when the plan changes the tailnet policy,
or deletes or replaces the Kubernetes provider or a namespace. The job never waits for the host's
checks, and goes ahead whatever they find. It does wait while a
[host switch](host-switches.md#the-unattended-switch) is running. After the apply, the job advances
`deployed/prod`.

```mermaid
flowchart TD
  Push["Checked push to main"] --> Inputs{"Candidate needs an apply?"}
  Inputs -->|No| Skip["Keep deployed/prod"]
  Inputs -->|Yes| Lease["Take the prod lease"]
  Lease --> Guard{"Candidate preview and plan guard"}
  Guard -->|Tailnet policy, provider or namespace| Hold["Owner review"]
  Guard -->|Passed| Apply["Refresh state and apply candidate"]
  Apply --> Tag["Advance deployed/prod"]
```

The stack is Pulumi's set of managed resources and their recorded state. A drift check compares live
resources with recorded state or with the configuration at a Git revision. A plan is the preview's
report of proposed operations. The prod lease is a Kubernetes record that lets one caller at a time
work with the stack.

The release applies the inputs at the tested commit, including the images described in
[Release pins](release-pins.md).

## The deployed revision

The release job fetches `deployed/prod` when its turn in the queue comes so it can skip any
candidate that the tag already holds. The job applies when any commit after the tag changes a Pulumi
input, so a later release applies what a previous run held or failed to apply. A revert of a failed
apply applies too, even when its inputs match the tag's, so it undoes what the failed apply left
live. If no commit after the tag changes a Pulumi input, the job keeps the tag in place. The job
stops if it cannot resolve the tag, the candidate is off `main`, or the tag and candidate have
diverged.

Move the tag only forward in Git history during an automated release. A failed apply can leave some
resources changed. If the apply succeeds and the tag move fails, the tag can still point to the
previous revision. Verify the live revision before correcting the tag. The job moves the tag before
running nixie's doctor, so the doctor can fail after the tag advances. A rerun of a run that moved
the tag finds the tag at its own commit. It applies nothing and runs only the doctor, so a release
cancelled before its doctor finished still gets checked.

## The plan guard

`bun run ci:check-prod-plan` holds a plan that has one of these steps:

- any operation other than a read, a refresh or no change on Tailscale's `Acl`. Have the owner
  review the `Acl` diff, because the `Acl` writes the whole policy file and can cut off access to
  every machine on the tailnet.
- a delete or a replacement of the Kubernetes provider or of a namespace, or an operation on either
  that the guard doesn't know. Replacing the provider replaces every resource under it, and deleting
  a namespace deletes its workloads and volume claims. pulumi-kubernetes replaces the provider when
  its `clusterIdentifier` changes, so keep the value when you rename the host.

Pulumi refuses to delete or replace a namespace or the cluster's provider too, because
`createNamespace` and `createClusterProvider` set `protect` on them. It refuses once an apply has
recorded the flag in the stack's state. The refusal fails the preview, so the job fails before the
guard can hold the plan, and the log names the resource. The guard holds such a plan only when the
resource is unprotected.

To delete one on purpose, use two pull requests:

1. Set `protect: false` on that resource alone where the program declares it, and merge. Wait for
   the release to apply the merge, which leaves the resource in place.
2. Remove the resource. The guard holds this plan, so
   [answer the held run](../../runbooks/prod-apply.md#answer-a-held-run).

To replace one on purpose, set `protect: false` in the pull request that makes the replacing change,
and set `protect: true` again once it is applied. A replacement of the provider replaces every
namespace too, so set `protect: false` on each of them as well.

The guard passes every other step, including other deletes, replacements and unknown operations. It
passes steps on the Onidel VM, its cloud firewall, DNS records, tunnel configurations and Cloudflare
Access too.

Pulumi still declares the Onidel VM, which geoff.cloud no longer runs on, until the owner cancels
its plan. Expect the apply to fail on a change to any VM input but its name, its IPv6 setting and
its firewall group, such as its CPU count. A change to any of those inputs replaces the VM, and the
VM sets `protect`, so Pulumi refuses the replacement. The VM also sets `retainOnDelete`, so a
replacement without `protect` would leave the old VM running in Onidel.

pulumi-kubernetes replaces a Secret or a ConfigMap on any change to its data. An object with a
generated name gets a new name, so a workload can switch to the new object while the old one still
exists. Set `deleteBeforeReplace` on an object with a fixed name, such as nixie's backup Secret, or
its replacement fails on the taken name.

The job fails without deciding whether to apply when it cannot read the preview, when the preview
reports an error, or when the plan has no step list, or has a step without an operation or without a
URN that names a resource type. If the guard holds a plan, the job reports the held step and the
candidate revision without exposing resource state. It then tries to release the lock, and fails at
its last step whether or not the release worked, so a lock it failed to release stays until its
lease runs out. The failed run joins the red-main break of its repo, which red-main files as one
item.

## The refresh and the apply

The job uses the JSON preview to decide whether to proceed. Wait for the guard to pass before
running the refresh that writes state, so a held run leaves the stack's state as it was. If the job
proceeds, it runs `pulumi up --skip-preview` against refreshed state without passing a saved plan.
The job retries selected transient failures on previews and refreshes. Keep the apply outside that
retry loop because it may have changed resources before failing.

`bun run drift` runs a refreshed preview that expects zero changes. The release job runs no drift
check. The host timer runs `pulumi refresh --preview-only --expect-no-changes` against recorded
state without evaluating the program, and reports drift that the next apply would overwrite. It uses
read credentials for the state backend and skips Onidel and Kubernetes resources because refreshing
them would use the full-account key and admin kubeconfig recorded for those providers. The timer
reports detected drift separately from check failures, such as a failure to take the lease.

## The prod lease and the Pulumi update lock

The release job and host timer use the `cloud-prod-state` Lease in `kube-system` so the timer cannot
run during automated applies. Hold the lease for the release through the preview, the apply, the tag
move and nixie's doctor. The job and timer limit how long they wait for the lease. They check the
version when changing the Lease so a caller releasing it late cannot clear another caller's lease.
If a holder disappears, its lease can expire. A rerun can reclaim its lease by run ID.

Pulumi keeps a separate lock on state writes. A stopped refresh or apply can leave that lock behind
after the Kubernetes lease expires. During cleanup, the job calls `pulumi cancel` only if the
refresh or apply step was cancelled and the lease check finds that run, even after expiry. After a
failed write, the job leaves the lock alone because another writer may own it. If the runner
disappears before cleanup, the owner can clear the abandoned update with
`bun run ops:cancel-prod-lock`.

Both `bun run ops:up` and `bun run ops:cancel-prod-lock` check GitHub for unfinished `Main` push
runs. Neither checks for a `Host` run, so wait for that one yourself. The manual commands take no
Kubernetes lease. Keep the owner's drift checks and preview around a manual apply because the manual
commands depend on the owner for those checks and leave the tag in place.
