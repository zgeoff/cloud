# Infrastructure as code

One Pulumi program, in `infra/`, declares the estate's cloud resources and every workload in the k3s
cluster, apart from the few under [What the program never owns](#what-the-program-never-owns), and
one stack, `prod`, holds the live state. Pulumi runs on Bun, and every run of the program reads its
inputs from 1Password through `op run`, so the program sees each secret only for the length of a
run. A preview changes nothing. The apply job applies each merged change on its own, unless its plan
guard holds the change for a person, and the guards at the top of the program stop a run whose
missing inputs would plan a mass delete. [The host](./host/host.md) covers the NixOS host, which
Pulumi does not drive.

## What the program owns

The program's root module reads the inputs once and composes the estate from groups, each a folder
with one entry module: the inputs, the edge (the VM, its cloud firewall, the zone, the backups
bucket, and the Fastmail records of `nixwashere.com`, the domain of Nix's mailbox), the tailnet,
public ingress, the cluster's workloads, impd's secrets and tokens, and observability. The root
module builds the cluster's Kubernetes provider and passes it to each group that runs a workload, so
no group creates another group's resources. A lint rule keeps that shape: it fails an import from
one group into a group above it or past another group's entry module, and a relative import into
another workspace package. Each provider manages its own part of the estate:

| Provider                  | Manages                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Onidel, this repo's own   | the VM and the cloud firewall outside it                                                                               |
| Cloudflare                | the tunnel and its routes, DNS records in both zones, `geoff.cloud`'s HTTPS redirect, the Worker, R2                   |
| Tailscale                 | the whole tailnet policy file, and the auth keys that tagged nodes join by                                             |
| Kubernetes                | every workload in k3s, through the cluster's API on the tailnet                                                        |
| impz, from `@impz/pulumi` | the impd secrets and tokens that cloud's services hold ([imp on the host](./host/imp.md#secrets-and-tokens-in-pulumi)) |

One Pulumi preview covers all five, so a change to a route, a grant and the workload behind them
reviews as one diff.

No Pulumi or Terraform provider for Onidel exists, so the repo builds a partial one in Go with
pulumi-go-provider's `infer` package and generates its TypeScript SDK
([the provider README](../../provider/README.md)). Onidel's API has no calls for block volumes, so
the VM's second disk was added by hand and the provider never sees it. The VM itself was made by
hand and imported, and almost every input replaces it, so the program protects it and keeps it on a
delete: a typo in its inputs fails the preview instead of destroying the host.

The provider is frozen: it takes version bumps of its dependencies and nothing else. It covers the
one VM and its firewall, which rarely change. What the provider grows into, and whether it is
replaced, both wait on whether the estate needs a second VM.

Whenever Pulumi mints a new value for either of two secrets, the program writes it into a 1Password
item outside Pulumi, so the item always holds the live value. imp's reusable tailnet key, which
imp's dev instances join by, goes into the `cloud` vault. The token of Grafana's MCP account goes
into the `zgeoff` vault.

## What the program never owns

- **The VM's second disk.** Onidel's API has no calls for block volumes, so the disk was added by
  hand.
- **The host's configuration.** The NixOS flake owns it, and a host switch applies it
  ([the host](./host/host.md)).
- **impd's DNS records.** impd writes the records for its own hostnames and its ACME challenges at
  run time, so a Pulumi declaration of them would fight impd on every apply
  ([imp on the host](./host/imp.md#dns-and-certificates)).
- **The owner's PC.** The gateway dials the PC's daemon over the tailnet, and the tailnet policy
  holds the PC's address, but nothing here configures it.

## State and drift

Pulumi keeps its state in an R2 bucket and encrypts each secret in it with a passphrase from
1Password. The state holds the secrets Pulumi generated, such as Grafana's admin password, and only
the passphrase opens them, so replacing the passphrase would strand every secret in the state.

Drift is any difference between the live resources and the code. The drift check is a preview that
refreshes from the live APIs first and fails on any change, so it passes only against the revision
that was last applied. A clean `main` passes only when every merged change is applied, because a
merged change nobody has applied yet reads as drift too. An apply is therefore bracketed: a drift
check from the last applied revision proves the baseline, a refreshed preview from the new `main`
shows only the reviewed changes, and a second drift check proves the apply landed. The apply job
runs that bracket on every apply.

A scheduled check catches drift between applies, such as a change made in a console, which no push
shows. It runs a refresh that only previews and never runs the program, so it compares each
resource's live state with the state file and needs none of the program's inputs. That refresh
configures each provider from the state, not from the run's environment. The Onidel provider's
config in the state holds the full-account API key, because Onidel offers no other kind, and the
Kubernetes provider's holds the admin kubeconfig. The check therefore leaves out every Onidel and
Kubernetes resource, and reads the rest with credentials that can only read: a read-only token for
the state bucket, and read-only Cloudflare and Tailscale credentials. It still needs the passphrase,
because Pulumi opens no state without it, so whatever holds the check's credentials also opens every
secret in the state. The check therefore runs on the host, from a root-only credentials file there,
and never on a GitHub runner. Its scoped read tokens live only in that file and in their items in
the vault `cloud`, so no workflow reads them. The passphrase and the alert webhook are shared: the
apply job reads its own copies of both from `cloud-deploy`, because every apply needs the
passphrase. Each credential and its scope are in
[the drift check runbook](../runbooks/drift-check.md).

The scheduled check and the apply job share one lock, the prod lock, so neither uses the state while
the other does. An apply changes resources before it writes them into the state, so a check that
refreshed during an apply would report the apply's own changes as drift. Pulumi's own state lock
cannot serve: a refresh that only previews never takes it, and the check's token for the state
bucket can only read. The prod lock is therefore a Kubernetes Lease in k3s, which both sides reach:
the host as root, and the apply job over the tailnet with the admin kubeconfig it already holds. A
side that finds the Lease held waits for the holder to release it. Each side holds the Lease for a
set time that covers its longest run, and never renews it. For the apply job, that time is the job's
time limit. The other side takes the Lease over once that time runs out, so a runner that dies
holding it blocks the scheduled check only until then. The apply job holds the lock from its first
drift check to its last step, and the scheduled check holds it around its refresh.

Some resources are declared to avoid drift on their own. The host's auth keys are single-use, so
after the host joins they read as used, and the program never mints them again until a reinstall
replaces them on purpose. A Service that the host dials by its cluster address pins that address and
ignores later changes to it, so a refresh never reads it as drift
([1Password Connect](./workloads/onepassword-connect.md)).

## The apply job

A merged change to a Pulumi input reaches production through a GitHub Actions workflow, because the
state lives in R2 and Pulumi's own hosted deployments apply only stacks in Pulumi Cloud. The job
runs on a GitHub-hosted runner, so it reaches the cluster over the tailnet as its own ephemeral
node.

```mermaid
flowchart LR
  CI["CI passes on<br>a push to main"] --> F{"Pulumi input changed<br>since deployed/prod?"}
  F -->|no| SK["skip"]
  F -->|yes| D1["drift check<br>at deployed/prod"]
  D1 --> P["refreshed preview<br>of the commit"]
  P --> G{"guard"}
  G -->|hold| H["end the run as held,<br>wait for a manual apply"]
  H -.-> U
  G -->|pass| U["apply"]
  U --> D2["drift check<br>at the commit"]
  D2 --> T["move deployed/prod"]
  T --> N["nixie API check"]
  N --> ND["nixie's prod doctor"]
```

The tag `deployed/prod` marks the last revision the job applied, and it moves only after an apply
and its second drift check pass. It is therefore the baseline for both the path filter and the first
drift check. The job's decision covers every commit since the tag, not only the commit's change from
its parent, so a run that GitHub dropped from the queue loses nothing: the next run applies every
change since the tag. A commit that is already at or behind the tag skips, and a tag outside the
commit's history fails the run, because only a person can say which revision is live. A person sets
the tag once, at the last revision applied by hand.

The job moves the tag with a token from the GitHub App `zgeoff-cloud-deploy-tag`, which has contents
and workflows write, and no other permission but the read access to repository metadata that every
App has. The job's own `GITHUB_TOKEN` can never have workflows write, and GitHub refuses a tag move
across a commit that changed `.github/workflows/` without it. The move still sets `force=false`, so
GitHub refuses a move that is not a fast-forward of the tag.

The job applies `infra/Pulumi.prod.yaml` as committed, with the images it pins. The run's
`store-images` job pushes the files, pepys and boxxy images that its tests ran, and when an image's
own inputs changed, the `pin-atc-gateway-images` job opens a pull request that pins the new digests.
The merge of that pull request rolls the service.

GitHub environments here offer branch policies and secrets but no required reviewers, so a guard on
the plan takes the reviewer's place. It reads the refreshed preview and holds the apply on any of
these:

- a delete or a replace, or any step that is not a create, an update, a refresh or a read, so an op
  Pulumi adds later holds too;
- any change to the tailnet policy, the VM or the cloud firewall, because each can cut the host off
  or open it, and the owner reviews a policy diff before it applies;
- any change to a tunnel's routes, to a DNS record, or to the Access application, policy or login in
  front of the gateway's sign-in pages, because each decides who reaches a public path or which
  tunnel serves a hostname;
- a failed drift check from the deployed revision, because the plan then holds changes nobody
  reviewed.

The guard passes one kind of replace: new data in a Secret or a ConfigMap whose name Pulumi
generates. pulumi-kubernetes replaces a Secret or a ConfigMap on any change to its data. When a
workload must restart on such a change, the program sets no name on the object, so Pulumi generates
a new name for each replacement and the workload rolls onto it. Pulumi creates the replacement
before it deletes the old object, so the workload never mounts a missing object. The preview lists,
for each replace, the fields that force it. The guard passes the replace when each of those fields
is `data`, `stringData` or `binaryData`, and the new name differs from the old one. When the program
sets the name, it also sets `deleteBeforeReplace` on the object, because Pulumi otherwise creates
the replacement first, and that create fails on the name the old object still holds. The guard holds
that replace. Two Secrets of [nixie](./workloads/nixie.md) hold the encrypted
`deploy/nixie/secrets.sops.yaml`, and the program sets no name on either, so a merge that changes
only that file applies without a person. A merge that changes `deploy/nixie/config.yaml` is held:
nixie's backup job keeps a copy of the file in the ConfigMap `nixie-backup-config`, which the
restore Job looks up by name, so the program sets that name and the guard holds the replace.

A held run writes the held revision in its summary, releases the prod lock, posts the hold to
Discord and then fails at its last step, so the commit shows a red X while prod is behind main. The
next push's run takes its turn. Read the held plan before you
[apply it by hand](../runbooks/workflows.md#apply-by-hand). A later push gets its own run, which
applies when its own plan passes the guard. Until someone applies or reverts the held change,
though, that plan still includes the change, because the tag sits behind it and the preview covers
the whole stack. The later run therefore ends held too. A failed apply or a failed second drift
check leaves the tag where it was, so the next run's first drift check fails and holds until a
person repairs the stack.

After the tag moves, the job checks that the applied commit's nixie client still speaks the API of
the nixie it deployed. It waits for nixie's rollout, then sends nixie a few calls through the k3s
API's service proxy, because the job's tailnet grants reach only k3s's API, Grafana, and HTTPS on
impd's node. Each call carries no session, and each calls a procedure that only reads, so the check
changes nothing in nixie even if nixie stopped asking for a session. The check passes when nixie
refuses every call with the contract's unauthorized error, which shows that the route, the client
header, the RPC encoding and each procedure still hold. The check is a step of the apply job, and a
failure there leaves the apply job green, because the apply is done by then. The workflow's `check`
job reads the step's outcome and fails, and Discord gets the failure.

The apply plans again from a fresh refresh, so the guard covers the preview and not the apply
itself. A change made outside Pulumi in the minutes between the two reaches the apply unguarded.

The drift checks, the preview and the refresh before the apply run again when they fail on an error
that a later try can pass: a server error from Let's Encrypt while the ACME provider refreshes
nixie's certificate, a server error from the Cloudflare API to a read, or a failed plugin download.
A preview changes nothing, and a refresh writes only what it reads into the state, so a second try
is safe. The refresh runs as a step of its own for that reason, and the apply that follows it skips
its own refresh. The apply never runs twice, because a failed apply can leave the stack half
changed. Pulumi's update plans would close the gap between the preview and the apply, but they are
experimental, and a plan they reject stops the apply partway, which leaves the stack half changed.

One run of the job runs at a time, and GitHub never cancels one in progress, because a cancelled
apply leaves the stack half changed. The job's concurrency group holds the whole job, from its
decision to the tag's move, and the job's filter keeps a failed CI run and a pull request's run out
of it. The group keeps every run that waits, up to GitHub's cap on a concurrency group, so no run
takes the place of another. GitHub starts the waiting runs first in, first out, but does not
guarantee that order, and a run starts when CI on its commit passes, so an older commit's run can
start after a newer commit's. Each run reads the tag only once its turn comes, so the older run
finds its commit already deployed and skips, and the tag moves only forward along `main` in any
order. The job runs its own scripts from the workflow's revision and takes only the Pulumi program
from the commit it applies, because GitHub runs `main`'s copy of the workflow for every run, and an
older commit's scripts might not match it.

The decision counts every commit since the tag that touches a Pulumi input, meaning a path under
`infra`, `deploy`, `provider`, `sdk` or `packages/topology`, and never compares the two trees. A
commit that reverts an input change while that change applies therefore still gets its own apply,
and a decision of nothing to apply stays right after the tag moves forward.

Before any run reaches the job's group, the `Main` workflow's own group queues it: the `Main` run of
a push waits behind the run in progress, and a third push replaces a run that still waits, so a
replaced commit gets no apply of its own. The next run holds its changes, because that run's
decision counts every commit since the tag. No `Main` run cancels another, so a new push never
cancels an apply in progress.

The job prints only each held step's op and resource name, never a resource's state, and its Pulumi
runs suppress the stack outputs, because the repo and its logs are public.

The job reads its secrets from its own 1Password vault, `cloud-deploy`, through a service account
whose token is the `release` environment's one secret. The vault holds a copy of each item `.env`
references and nothing else, so a leaked token reaches no item the program does not already read.
The job points `.env` at that vault before it resolves anything. Its tailnet node joins through a
federated identity, with no stored key, as `tag:cloud-deploy`, whose grants reach the k3s API and
Grafana's NodePort on the host, and HTTPS on impd's node, which serves impd's API and the imps'
HTTPS routes ([the tailnet](./network/tailnet.md)).

Some writes stay with a person. The program copies each new `tag:imp` key into the `cloud` vault,
and each new token of Grafana's MCP account into the `agents` vault. The job's account can write
neither vault. A new key or token also replaces the command that copies it, and the guard holds that
replace. The job's account cannot write them, so apply that change by hand, from a 1Password session
that can write the vault the plan writes ([apply by hand](../runbooks/workflows.md#apply-by-hand)).
An apply with `GRAFANA_MCP_OP_TOKEN` unset skips the token's copy
([rotate a credential](../runbooks/workflows.md#rotate-a-credential)). A NixOS switch and an
agent-image rollout run by hand ([workflows](../runbooks/workflows.md)).

## Guards

A missing input can read as "this subsystem is gone", and Pulumi would then plan to delete it. The
program therefore checks every input that decides whether a subsystem exists, and throws instead.
The program's entry module reads the stack config and the environment once and hands both to the
inputs group, which runs every check before any resource registers. A lint rule bans a direct read
anywhere else, so no check can move behind a resource. An unset variable and one that holds only
whitespace fail alike:

- **The cluster mode.** The stack config states whether the cluster is managed. An unset mode fails
  the run, and a managed cluster with no kubeconfig fails it too, because otherwise a run outside
  `op run` would plan to delete every cluster resource.
- **Connect's credentials.** A managed cluster needs the Connect server's credentials, as non-empty
  JSON, for the same reason, and the error never holds the value.
- **The gateway's inputs.** With the gateway configured, one schema checks its stack config: both
  images pinned by tag and digest, the gateway's image a real release rather than the test stand-in,
  the public URL an https origin, and each daemon's name, address and ID, with the default daemon
  among them. Each daemon also needs its bearer token. The preview fails and names the input, so a
  bad value never reaches a pod that crash-loops ([the atc gateway](./workloads/atc-gateway.md)).
- **The gateway's backup.** Its backup inputs are all set or all unset. A partial set fails the run,
  because a silent drop of the backup job would read as success.
- **The alert webhook.** Discord alerts turned on with no webhook fail the run, so the flag never
  deploys an Alertmanager that sends nothing.

The guards fail closed, so the one setting that removes a subsystem on purpose is an explicit one: a
cluster mode of `none` plans the delete of every cluster resource, and nothing in the program sets
it.
