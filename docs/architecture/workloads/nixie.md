# nixie

nixie is the owner's assistant: a server that keeps its state in SQLite, a web client in front of
it, and an imp for every model loop it runs. It runs in k3s from nixie's released images, and it
answers on the tailnet only, at one public name that points at the host's tailnet address. nixie
reaches impd over the tailnet with a token limited to its own imps. That token cannot add a secret,
so the host owner adds nixie's model credential to impd by hand before nixie starts. The prod apply
adds each release's sandbox images to impd before nixie rolls, so the new pod finds them in place.
Every model request of nixie's sandboxes passes the [model gateway](../../runbooks/model-gateway.md)
on the host. The gateway counts each provider's and each route's day and month and refuses requests
past the limits in the host config, and nixie pauses at its spending stop. nixie reads the counts,
and raises a day within its cap, through the gateway's control relay on the host's tailnet address,
which nixie's network policy opens to the pod. nixie reaches the atc gateway for coding sessions at
its public URL, outside the tailnet. For the grants on the route in and out, see
[the tailnet](../network/tailnet.md). For the steps of a deploy, an upgrade and a rotation, see
[the nixie runbook](../../runbooks/nixie.md).

```mermaid
flowchart LR
  D["owner's device"] -->|"HTTPS, tailnet"| T["Traefik<br>host's tailnet address"]
  T -->|"/rpc"| N["nixie"]
  T -->|"every other path"| W["web client"]
  W --> N
  G["git-sync"] -->|"shared volume"| N
  N -->|"HTTPS, tailnet"| I["impd"]
```

## The pods

The Pulumi program calls `createNixie` from `@heynixie/pulumi-k8s`, the component that each nixie
release publishes, and the release check moves its version beside the images
([Release check](../../runbooks/release-check.md)). The component registers the StatefulSet, both
Services, the web client's Deployment, the config ConfigMap, the nixie and definitions Secrets, and
the backup's CronJob and Secret, in the shape of the release it comes from. This repo passes it the
rendered config, the secrets file, the host's age identity, the definitions key, the images, the
storage class and the backup's schedule and environment. This repo creates the namespace, the
network policies, the sandbox image step, the prod check's account, the backup's pull secret, the
ingress and the restore ConfigMaps itself. nixie runs as one replica of a StatefulSet, because
SQLite takes one writer, and a rollout stops the old pod before it starts the new one. The
StatefulSet starts and replaces its pod without waiting for it to turn ready, so an apply that fixes
an unready nixie rolls it out. The data volume is a claim of the retaining storage class that the
atc gateway's volume uses, so deleting the claim keeps `nixie.db` and the key store beside it.

nixie stages a backup set of both databases on its data volume, and a nightly CronJob runs the job
in the `nixie-backup` image of nixie's release, which ships each set with restic to two repositories
in nixie's own R2 bucket: `nixie.db` to the data repository, and `keys.db` to a key repository that
keeps the newest set alone, so a forgotten item's key leaves the key repository at the next set. The
data repository's older snapshots tagged `nixie` hold a whole `keys.db` until retention drops them
or an operator purges them
([purge a forgotten item](../../runbooks/nixie-backup.md#purge-a-forgotten-item-from-old-snapshots)).
Kubernetes never retries a failed run, because a second run would skip the set whose failed receipt
the first wrote, and exit 0.

Each repository has its own password, which only 1Password and the backup's Secret hold, and nixie's
own container mounts neither. Only nixie's commands open nixie's databases, so nixie may change its
files between releases without breaking the backup. The CronJob runs as nixie's user, so nixie can
remove what the job leaves. The record keys stay useless without the deployment key in the secrets
file. For the steps, see [nixie's backup](../../runbooks/nixie-backup.md). The volume sits in k3s's
data directory on the encrypted zvol on the second disk, so no Onidel snapshot holds the databases
([protection at rest](../secrets.md#protection-at-rest)).

The web client is a Deployment of its own, because it holds no state, no secret and no database. It
calls nixie's API at its cluster address, and the browser calls `/rpc` on the web client's own
origin. Pulumi creates the web client after nixie, so a first deploy starts the API before the
client that calls it.

Pulumi waits for the StatefulSet and the web client's Deployment to report ready pods, and never for
their Services. The StatefulSet names the API's Service, so Pulumi updates the StatefulSet after
that Service, and a Service that waited for ready pods would hold back the rollout that brings them.

Neither pod mounts a service-account token. Both containers run as their images' users on a
read-only root, with writable volumes only for nixie's data and each container's temporary
directory. nixie's health endpoint listens only once migrations and the integrity check finish, so
the pod's startup probe waits on liveness before the readiness probe takes over. Once nixie has
turned ready, the readiness probe takes it out of its Service only when the database or the
definitions seed fails, because nixie cannot serve without them. nixie's dependency parts are impd,
the conversation imp and the disk. When one fails or answers slowly, that part reports unready and
nixie answers 200 with the status degraded, because nixie is the only endpoint behind its Service
and still serves its API. The NixieDegraded alert watches that status
([alert rules](observability.md#alert-rules)).

## Configuration and definitions

nixie reads its settings from `deploy/nixie/config.yaml`, which Pulumi turns into a ConfigMap
mounted at the path nixie reads. Pulumi adds the `imp` section, impd's URL and the host's addresses,
from `packages/topology`, so the file holds no copy of them. CI runs the rendered file through the
validation of the nixie image the stack config pins (`deploy/nixie/config.bats`), so a file that
nixie refuses fails its pull request and never reaches the deploy. The ConfigMap and both Secrets
have no fixed name, so a change to any of them replaces it, and the StatefulSet rolls onto the new
name. nixie reads each file once at start, so a roll is how a change reaches it.

nixie reads its definitions, the persona and the rules in the private repo
`zgeoff/nixie-definitions`, from a directory. A git-sync sidecar clones that repo's `live` branch
over SSH into a volume the two containers share, and pulls it again every minute. A merge to the
repo's `main` branch changes nothing in production: a commit reaches nixie only when someone
promotes it to `live`, as
[the definitions repo's readme](https://github.com/zgeoff/nixie-definitions#going-live) describes.
git-sync swaps a `current` link to each new checkout in one rename, and nixie reads through that
link, so a seed never sees half a checkout. On a first start the seed retries until the first clone
arrives. git-sync retries a failed fetch every minute and never exits on one. Its readiness probe
fails only until its first good sync, so a GitHub outage leaves the pod ready, and nixie serves the
last checkout. The NixieDefinitionsStale alert reports that state with the time of the last good
fetch ([alert rules](observability.md#alert-rules)). The pod's file-system group is a supplementary
group of both containers, so git-sync can read its key and nixie can read git-sync's checkout.

nixie never writes to that checkout. When nixie writes a skill, it opens a pull request in
`zgeoff/nixie-definitions` as a GitHub App, whose private key its secrets file holds, and git-sync
brings the skill back once someone promotes the merged commit to `live`.

nixie, not this repo, owns the definitions format:
[nixie's definitions doc](https://github.com/zgeoff/nixie/blob/main/docs/architecture/core/definitions.md#the-definitions-format)
defines it, and each nixie release publishes the JSON Schema of the definitions manifest.

## Secrets

nixie decrypts its own secrets file in its own process at start and keeps the plaintext in memory.
The file is `deploy/nixie/secrets.sops.yaml`, encrypted with sops to two age recipients: the host
key, which the pod holds, and the recovery key, which stays in 1Password and off the host. The repo
holds only the public halves, in the sops config beside the file. The file holds the deployment key
that wraps every record key, nixie's impd token, the private key of the GitHub App that opens a pull
request in the definitions repo for each skill nixie writes, the atc gateway's service token as
`atc_token` under `connector_credentials`, and the owner's name under `settings`, which the
configuration names as `deployment:owner_name` so the name stays out of this public repo.

Pulumi puts the encrypted file and the host's age identity into one Secret, and only the nixie
container mounts it. The Job that adds nixie's sandbox images reads a copy of that Secret
([sandbox images before a roll](#sandbox-images-before-a-roll)). git-sync's deploy key and GitHub's
pinned host key sit in a second Secret that only git-sync mounts, so neither container holds the
other's credential. The deploy key reads the definitions repo and nothing else. git-sync reaches
GitHub's SSH on port 443, because the host blocks outbound port 22.

## The prod check's access

nixie's verify CLI has a read-only `prod` target, whose doctor reads the cluster with kubectl and
whose reads call nixie's API. Each half has its own credential, and neither can change nixie.

The doctor reads the cluster as the service account `nixie-verify`. Its Role grants only `get`, each
on one named object: the pod `nixie-0` and its log, the StatefulSet `nixie`, and `services/proxy` on
`http:nixie:http`. The API server authorizes a proxy call by the whole name in the URL, scheme and
port included, so the API server refuses the call when the Role grants only the bare Service name. A
`get` through the proxy reaches nixie's API port as an anonymous call, because the API server strips
the caller's token before it proxies. The account cannot list, exec, port-forward, read a Secret or
proxy to another Service, and the port-forward guard in the Pulumi program checks the Role like any
other.

No pod runs as the account, so it has no mounted token. Two callers mint one with the admin
kubeconfig:

- The `release` job of the `Main` workflow mints a short-lived token after each apply, and runs the
  doctor of the release that the commit pins ([prod apply](../../runbooks/prod-apply.md)). The
  doctor and its install run in a container that mounts only the checkout, the token's kubeconfig
  and kubectl, so no nixie dependency can read the admin kubeconfig on the runner.
- The owner mints a token that lasts months into a kubeconfig in vault `nixie`, for an agent's prod
  check
  ([`ops:store-nixie-verify-kubeconfig`](../../runbooks/ops.md#bun-run-opsstore-nixie-verify-kubeconfig)).

The reads use an API token, and nixie answers only read procedures for that token. `config.yaml`
lists the token's SHA-256 under `api.read_only_token_hashes`, and the token itself stays in vault
`nixie`, so the public repo holds no credential. The release job runs no read, because the
conversation and the task list are the owner's data.

## Coding sessions

nixie lists, joins, reads, messages and stops coding sessions through the atc gateway, as the
service client `service:nixie`. Its token holds the `spawn` scope, so it can start and steer
sessions ([service tokens](./atc-gateway.md#service-tokens)). The `coding.atc` section of
`config.yaml` lists the targets nixie uses: the owner's PC's `local` and `cloud` targets, and
geoffcloud's one target. Its default target is the PC's `cloud` target, an imp sandbox.

nixie calls the gateway's typed fleet API under its public URL, at `https://atc.geoff.cloud/rpc`,
through the tunnel, because it accepts only an `https://` gateway URL. Since nixie 0.124.0 it drops
the `/mcp` that `config.yaml` names. The namespace's egress deny refuses only the tailnet range and
Podman's subnet, so the call needs no egress allow. Each daemon's own config must also grant
`service:nixie` its targets: a daemon refuses a principal its `principals` does not list. The PC
daemon's config lives on the PC, and it reads a change only at a restart.

## Reaching impd

nixie calls impd's API at `dash.impz.geoff.cloud` over HTTPS. A pod has no tailnet identity of its
own, so the call leaves through the host's node as `tag:cloud`, on the tailnet grant to impd's node
for HTTPS that the policy names as nixie's route to impd. That grant keeps the route open when the
health probe's grant changes. For how the two grants combine, see
[the tailnet](../network/tailnet.md#identities). impd delivers each tool call from an imp back over
nixie's own connection, so the pod opens no inbound port for its tools.

The grant belongs to the host's node, so an egress NetworkPolicy decides which pod in nixie's
namespace may use it. nixie's pod and the Job that adds its sandbox images reach impd's node, on
HTTPS only. The namespace's deny refuses the tailnet range to every other pod there, among them the
web client, the backup and restore jobs, and the restore test's nixie, which carries no label of
nixie's own. Traefik's namespace holds the same deny
([which pod uses each grant](../network/tailnet.md#which-pod-uses-each-grant)).

nixie's impd token can manage only imps whose names carry nixie's prefix, grant only nixie's model
secrets to them, and add images from nixie's registry path under names with nixie's prefix. nixie's
start adds each sandbox image of its release that impd lacks, under the name it derives from the
image's kind and the head of its digest. impd refuses a secret add to such a token, because a secret
is host-wide. The host owner therefore adds one model secret per profile as root, under the name
nixie derives from a digest of the profile, the auth header and the model host. The name leaves the
credential out, so nixie's secrets file holds no model credential, and a rotation replaces each
secret's value in impd under the same name, with no deploy.

## Sandbox images before a roll

The prod apply adds a release's sandbox images to impd before Pulumi rolls nixie's StatefulSet. At
start, nixie adds each image of its sandbox manifest that impd lacks. On a roll, nixie already holds
definitions, and then its first seed waits for the conversation imp, which waits for those images.
The new pod first turns ready only once impd holds them all. A pull takes minutes, so without the
earlier add the new pod would stay unready after the old pod stopped. Pulumi runs a local command on
the apply's machine. Every resource of the component waits for that command, among them the
StatefulSet and every Secret that nixie's pod reads. The restore Job's copy of the config, the
ConfigMap `nixie-backup-config`, waits for the roll. The command runs these steps:

1. The command creates a ConfigMap that holds the add script, bundled into one file, because the
   nixie image holds Bun but none of this repo's packages.
2. It starts a Job in nixie's namespace from the new nixie image, and waits for the Job to finish.
3. The Job decrypts only nixie's impd token from the secrets file, with the host's age identity, and
   reads the image's sandbox manifest. It reads both from its own copy of nixie's Secret.
4. The Job adds each image that impd lacks, with nixie's own token and under the names nixie
   derives. It refuses an image that impd holds under the same name at another digest.
5. The command prints the Job's log and removes the ConfigMap.

A failed or timed-out Job fails the command, and Pulumi then changes none of the resources that wait
for it. The old nixie keeps serving, and a restart reads the config it accepts: a release's config
can hold a key that the older nixie's schema refuses. Pulumi replaces the Job's copy of the Secret
before the command runs, and deletes the old copy in a later apply, after its Job has ended. An
apply run with `--continue-on-error` deletes it even when the add fails again, so nixie's own Secret
waits for the command: nixie-0 never mounts a deleted Secret. impd admits the Job's pulls as it
admits any imp outside its priority patterns, so a pull fails when other imps fill impd's memory
budget, and the RAM that impd keeps for nixie stays unused.

Pulumi runs the command again only when the Job it describes changes, which a new nixie image or a
new secrets file does. The Job is no Pulumi resource: Kubernetes refuses a change to a Job's pod
template, so Pulumi would replace it at each release, and the deploy's guard holds a Job's replace.
Each run starts a fresh Job, so a retry reads impd again rather than trust an earlier Job's result.

The Job adds without a pin, because nixie's token cannot pin an image. impd never evicts an image
used recently, and an add counts as a use, so the image stays until the new conversation imp holds
it. Delivery pins the images afterwards, as
[nixie's runbook](../../runbooks/nixie.md#pin-nixies-sandbox-images) describes. nixie's own add at
start stays as the fallback for an image that impd lost between the Job and the roll.

## The route in

nixie's public name, `nixie.geoff.cloud`, is a DNS-only record at the host's tailnet address, so it
resolves anywhere and answers on the tailnet only, the pattern impd's names follow. Traefik serves
the route as nixie's ingress controller. It holds the host's HTTPS port through a hostPort bound to
the tailnet address alone, so no other interface answers. It runs in its own namespace,
nixie-ingress, because Pod Security's `baseline` level refuses a host port, and that namespace alone
goes without the level while nixie's own pods keep it
([cross-cutting rules](../overview.md#cross-cutting)). It serves the Ingress objects of nixie's
namespace and of pepys's, because two pods cannot both hold the host's port 443: pepys's namespace
joins while [pepys's tailnet route](./pepys.md#the-apis-tailnet-route) is on. It serves no
dashboard. The NixOS firewall trusts the tailnet interface, and the tailnet policy lets every
member's device reach the host on HTTPS ([firewalls](../network/firewalls.md)).

The Ingress sends `/rpc` to nixie and every other path to the web client. Its certificate comes from
Let's Encrypt through a DNS-01 challenge that the Pulumi run answers with Pulumi's own Cloudflare
token, so no DNS token enters the cluster. The run stores the certificate as a TLS Secret, and an
apply near expiry renews it. Nothing renews it between applies, so the owner applies at least once
in each renewal window ([the runbook](../../runbooks/nixie.md#renew-the-certificate)).
