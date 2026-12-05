# imp on the host

impd, imp's daemon, runs every imp on the host as a Firecracker microVM, and it runs as imp ships
it: one `imp-host` container under the host's rootful Podman, set up by imp's NixOS module. impd
schedules its own microVMs, needs KVM and a ZFS pool, and runs its own tailnet node, so it sits
outside k3s. Its state is one SQLite database, a set of secret files and its images, on its own ZFS
dataset. This repo pins impd, wires it to the host and copies that database before every upgrade.
[The host](./host.md) covers the disks and the switch, and [secrets](../secrets.md) covers how
impd's secret files arrive.

## Two pins

The host pins imp twice, and an upgrade moves both together. The flake pins imp's NixOS module,
which sets up the container, its units and its firewall table. The module's default image is the
`imp-host` tag of the module's own release, and the host's configuration pins that image by digest
as well, so a tag that is pushed again can never change what runs. The two pins must name the same
release, because a mismatched pair would run one release's daemon under another release's module.

## How impd is reached

impd serves its API on the host's loopback and on its own tailnet node, `imp-geoffcloud`, tagged
`tag:imp`. Its plain-HTTP listener also answers on Podman's bridge, which the next paragraph covers.
The cloud daemon and the health probe use the loopback, so neither needs a tailnet grant to impd.
The tailnet node serves impd's API and each imp over HTTPS at `dash.impz.geoff.cloud` and
`<name>.impz.geoff.cloud` ([the tailnet](../network/tailnet.md)).

imp-host runs on Podman's default network, whose bridge and subnet the host's configuration pins
from the shared topology. imp-host filters inbound traffic only from its imps' interfaces. From
Podman's bridge, every listener in the container answers, impd's plain-HTTP API, its SSH server and
imp's credential broker among them, so impd's token is the only gate inside the container. The
host's own table therefore drops pod traffic to Podman's subnet
([firewalls](../network/firewalls.md#the-narrowing-table)), and on Podman's bridge only the host and
the containers reach imp-host.

Three relays on the host's address on that bridge carry the broker's requests for three made-up host
names to Services in the cluster, because imp's forward table drops imp-host's own traffic to the
cluster's ranges: `op-connect.imp.internal` to 1Password Connect, `pepys.imp.internal` to pepys
ingest and `boxxy.imp.internal` to the boxxy worker Service
([firewalls](../network/firewalls.md#the-narrowing-table)). The pepys and boxxy secrets each require
an imp identity token, which the next paragraph covers.

impd signs an imp identity token for each request of a broker secret that requires one, and names
itself `geoffcloud` in the token. A service behind the broker pins impd's public keys under that
name, from `impz identity jwks`, and so tells one imp from another. A change of the name orphans
what each service stored under it.

The container gets no socket of a container engine, and the host runs no Docker: impd fetches its
builder image from the registry itself. Host tools reach impd through `podman exec imp-host`. A host
unit that calls imp's CLI this way names root's home with `-e HOME=/root`, where the CLI finds
impd's token. Without it, Podman sets the home from imp-host's `/etc/passwd`, which it reads through
the container's root filesystem as the calling unit's mounts show it. A unit's own mount namespace,
such as one from `PrivateTmp`, made before imp-host's container started, never shows that
filesystem, so the home would be empty and impd would refuse every call. For the same reason, a host
unit reads a file of the container with `podman exec` rather than `podman cp`. The module also loads
the `inet imp-forward` table, which drops traffic from imp-host's bridge to the cluster's pod and
service ranges, because an imp is an agent sandbox and must not reach a workload
([firewalls](../network/firewalls.md)).

impd holds the host's memory budget for imps and refuses a boot that would exceed it, while an idle
imp sleeps to disk and frees its memory. The ZFS cache has a cap of its own, so the pool and the
imps never compete for the rest of the host's memory.

impd boots every imp of fixed memory on huge pages, except one whose snapshot is on base pages (see
the pool below), and restores and wakes it through a page handler
([imp's huge pages](https://github.com/zgeoff/impz/blob/main/docs/architecture/lifecycle/huge-pages.md)).
A guest on huge pages takes one fault on the host where a guest on base pages takes 512, and those
faults take most of a template restore's time on this nested host. nixie's sandboxes, the imps named
`nixie-*`, have fixed memory and run on huge pages. Every other kind of imp is elastic and runs on
base pages: the agent imps that atc sessions run in, the dev imps, the harness imps, the agent image
check's imp, the preview service's imps and impd's image builders.

impd keeps part of the huge page pool for nixie's sandboxes, because a person waits on each nixie
turn and an agent imp does not
([imp's priority imps](https://github.com/zgeoff/impz/blob/main/docs/architecture/lifecycle/ram-governor.md#priority-imps)).
impd refuses any other imp's boot or wake that would take the kept memory, while a nixie sandbox can
use the kept memory and the rest of the pool. The host's `configuration.nix` sets the kept size
beside the sandboxes it covers. impd keeps none of it in the part of the budget past the pool, so
the elastic imps can use all of that part.

The host reserves a fixed huge page pool early in boot, and the kernel makes no huge page past it.
`configuration.nix` sets the pool's size apart from impd's memory budget, and the budget is larger
than the pool. impd gives guests on base pages only the budget less the pool, so the agent imps run
in that part of the budget. A switch that lowers the pool frees its unused pages on the running
host, with no reboot. Each page in the pool is lost to the host's ordinary memory while the pool
holds it, whether imps use it or not. Firecracker maps the pool without a reservation, so a guest
that faults past an empty pool dies of SIGBUS. impd admits a fixed-memory imp's boot or wake into
the pool only when free pool pages cover it. The pool is fixed because a pool made on demand would
fail when memory fragments. A fixed-memory imp whose snapshot is on base pages wakes there when that
part of the budget has room, and otherwise boots cold onto the pool.

The imps yield CPU to the cluster rather than hold a cap. Rootful Podman starts its containers,
imp-host the only one, in `machine.slice`, whose CPU weight of 10 sits below the weight of
`system.slice`, where k3s runs, and of the kubelet's `kubepods.slice`. The kernel splits a busy CPU
between sibling cgroups by weight, so under load the pods and k3s get the larger share, while on a
quiet host the imps use every core. impd's own weights for each imp's cgroup, inside the container,
only order the imps among themselves.

## Secrets and tokens in Pulumi

The Pulumi program declares some of impd's broker secrets and named tokens in `infra/impd/`, through
the `impz` provider of `@impz/pulumi`. It reaches impd's API at `dash.impz.geoff.cloud` with its own
host-wide manage token, `cloud-prod-apply`, whose value sits in the 1Password item
`impd-prod-apply-token`.

| Kind   | Names the program declares                                                                                                        |
| ------ | --------------------------------------------------------------------------------------------------------------------------------- |
| secret | `boxxy`, `boxxy-github-token`, `pepys-telemetry`, `op-connect`, `preview-model-counted`, `github-imp-agents`, `linear-imp-agents` |
| token  | `atc-cloud`, `nixie`, `preview`, `agent-image-build`                                                                              |

- An apply writes each secret's value from its 1Password item, through the `.env` variable that
  names the item. A new value keeps the secret's grants. To rotate a value, follow its row in
  [Rotate a credential](../../runbooks/workflows.md#rotate-a-credential). The `release` job of the
  `Main` workflow applies only a new commit, so it never runs for a change in 1Password alone.
- An apply sets each token's scope, imps, grantable list and image ref prefix. In a token's
  grantable list, the program names each secret it declares by its Pulumi reference, and any other
  secret, such as `gh` or `glm`, by its name.
- The program declares each secret and token with an import of its name in impd, so it adopts the
  one in impd. impd lacks one only after it loses state, as after a lost disk: add it back by hand
  before the next apply, as the recovery runbook says. Each holder's copy of a token's value comes
  from the mint in that holder's runbook. When impd lacks a token, mint it by hand with the scope,
  imps and grantable list that `infra/impd/build-impd-token-specs.ts` declares. When impd lacks a
  secret, add it by hand with the binding that `infra/impd/build-impd-secret-specs.ts` declares, as
  [Add a declared secret by hand](#add-a-declared-secret-by-hand) shows. The next apply adopts
  either.
- nixie's grantable list is the list of names in `infra/impd/build-impd-token-specs.ts`, kept by
  hand. It holds impd's list as the program adopted it, which differs from the profiles in
  `deploy/nixie/config.yaml`. When you add a profile, add its secret to impd under the name in
  [nixie's model secrets](../../runbooks/nixie.md#add-nixies-model-secrets-to-impd) first, then add
  the name to the list. impd refuses a grantable list that names a missing secret, and the apply
  fails. When you take a name off the list, the apply removes that secret's grants from nixie's
  imps.
- When a secret or token leaves the program, the apply leaves it in impd.
- The program reads impd's identity trust document, `impz identity jwks`, through the same provider.
  It gives that document as `geoffcloud.json` to pepys ingest and the boxxy server, which verify the
  tokens that impd signs for its imps. Right after a rotation of impd's keys, apply by hand from
  `main`, as [Rotate a credential](../../runbooks/workflows.md#rotate-a-credential) says for them:
  the `release` job of the `Main` workflow applies only a new commit, and until the apply, both
  refuse tokens signed with a new key. Pepys and boxxy deploy only while stack config
  `geoff-cloud:impd` is `'true'`: the program fails at load otherwise.

Pulumi can't change a token's scope or imps. It replaces the token by minting the new one before it
removes the old one, and impd refuses a second token with the same name, so the apply fails. Change
one by hand:

1. Remove the token with `impz token rm <token_name>`. Every holder of its value fails from here.
2. Mint it again with the new scope or imps, and give each holder the new value, as that holder's
   runbook mints it.
3. Merge the change to `infra/impd/build-impd-token-specs.ts`. The guard holds its run, because the
   refresh found the token changed outside Pulumi. Read the plan, expect no replace of the token,
   and apply it as [Answer a held run](../../runbooks/prod-apply.md#answer-a-held-run) says.

### Add a declared secret by hand

`host_imp` is the helper at the top of [Previews](../../runbooks/preview.md). Read the value from
the 1Password item that `.env` names for the secret, and send it on stdin. A static binding with one
rule takes the rule's host, its upstream when it has one, and `--identity` when the rule asks for an
identity token:

```bash
op read --no-newline op://cloud/<item>/credential | host_imp secret add <secret_name> \
  --kind static --hosts <host> --header authorization --scheme bearer \
  --upstream <upstream_url> --identity
```

Leave out `--upstream` or `--identity` when the declared rule has none. For a secret whose binding
is the `github` preset, run `host_imp secret add <secret_name> --kind github` with the value on
stdin.

### A change to a secret's binding

**CAUTION:** A change to any field of a secret's binding rebinds the secret, an upstream's port
included. impd deletes every grant of the secret and gives it a new generation.

The same apply adds the secret again to the grantable list of each token in the program that names
it. Nothing outside the program gets it back. Before the apply, record which imps hold the secret
with `impz secret ls --json`, and for each of those imps, the methods and paths of its grant with
`impz grants <imp_name> --filters`. After the apply:

1. Grant the secret again to each imp that held it, such as the atc daemon's harness imps, with
   `impz grant <imp_name> <secret_name>`. Pass `--methods` and `--paths` as the grant had them: a
   grant without them lets the imp send the secret on every request to the secret's hosts.
2. Fix each token outside the program that lists the secret. `impz token ls --json` names the secret
   in the token's `staleGrantable` list. Set the token's whole list again with
   `impz token set <token_name> --grantable '<grantable_list>'`.

## Images on the pool

impd keeps its images on `tank/imp`, which shares the pool with the `tank/cloud` datasets and the
k3s zvol, and it removes images under storage pressure. The host's configuration sets impd's two
marks: once an image add, a build or a template leaves the dataset's usage at the high mark or
above, impd removes unused images, least recently used first, until the usage falls under the low
mark
([imp's image eviction](https://github.com/zgeoff/impz/blob/main/docs/guides/images.md#evict-images-under-storage-pressure)).
The high mark sits low enough that a builder imp's disk still fits above impd's disk reserve.

impd never removes a pinned image, so each image that a config outside impd boots by name carries a
pin. The preview service's image unit pins the preview image, and the agent image build pins each
image that passes its check, then unpins the older ones that no atc target boots, keeping the newest
two, so a pile of pinned agent images never fills the pool
([the build](../../runbooks/agent-image.md#build)). nixie adds its sandbox images with its own
token, which cannot pin, so delivery pins each release's new sandbox images as root, as
[nixie's runbook](../../runbooks/nixie.md#pin-nixies-sandbox-images) describes. nixie adds an
evicted image again before it creates a sandbox on it, so an image that misses its pin costs a pull.

## DNS and certificates

impd owns the DNS records for its hostnames. It writes DNS-only records for `dash.impz.geoff.cloud`
and `*.impz.geoff.cloud` at the tailnet address of its own node, `imp-geoffcloud`, so the names
resolve publicly but answer only on the tailnet, and it gets a wildcard certificate for
`*.impz.geoff.cloud` through Cloudflare's DNS-01 challenge with a token scoped to that job. Pulumi
never declares these records or the challenge record, because impd rewrites them at run time and an
apply would undo its work. impd rereads the token file when it changes, so a rotation needs no
restart.

impd also opens a public MCP listener for `impz.geoff.cloud`, imp's MCP and OAuth route for hosted
assistants, which names that host as its OAuth issuer and serves MCP at `/mcp`. The bare name is the
tunnel's alone, and impd never writes a record for it, while the tailnet names sit under it.
imp-host publishes it on the host's loopback only, and the `cloudflared-impz` service on the host
carries the route's name through a Cloudflare tunnel, whose proxied record Pulumi declares
([the impd tunnel](../network/public-ingress.md#the-impd-tunnel)).

A service client signs in on the same route with a secret and no person present, through OAuth's
`client_credentials` grant. `services.impd-service-clients` in the host config lists each client
with its scopes, the imps it may reach and the sha256 digest of its secret. The secret stays in its
owner's vault. The module writes two files to `/etc/imp`, which imp-host mounts read-only, names
them in impd's settings, and takes the token file's resource from impd's public MCP origin. impd
reads them only at start, so a change to a client restarts imp-host at the switch. impd refuses to
start on a file its parser refuses, so the module's assertions refuse such a client list before the
build. `wringer-ro` is impz's verify client: it reads every imp, with the `read` scope only.

To rotate a client's secret, add the new digest beside the old one, switch, move the client to the
new secret, then remove the old digest and switch again. A client holds at most two digests.

## The database

impd's database is SQLite in WAL mode on the dataset `tank/imp`, an encryption root of its own that
the host unlocks at boot with the pool's key
([protection at rest](../secrets.md#protection-at-rest)). The dataset mounts only inside imp-host,
so the host's own view of impd's state directory is empty. WAL mode means the database file alone is
never a consistent copy while impd runs: a tar of the live files can catch the main file and its log
at different moments. A copy therefore runs inside the container, with SQLite's `VACUUM INTO`, which
writes one consistent file while impd keeps writing. The copy script checks the copy's integrity on
the host and records, beside it, the newest migration it holds, the imp version and the exact
`imp-host` image that wrote it ([copying the database](../../runbooks/workflows.md#upgrade-imp)).

A restore is one-way, because impd's migrations run forward only: a database restored under a newer
impd than wrote it is migrated forward again at start, and an older impd cannot read a newer one.
The restore script therefore pairs the copy with the NixOS generation whose image matches the copy's
record, and it fails closed:

1. It checks every precondition with impd stopped, and changes nothing if one fails.
2. It saves the stopped database, its WAL files and impd's secrets, and checks the saved copies.
3. It stages the copy beside the database, checks it there, and replaces the database with one
   rename.
4. It unmounts the dataset cleanly, activates the matching generation, starts imp-host and checks
   that it runs the copy's image.

A NixOS switch can restart a unit masked at run time, because the units in `/etc` take precedence
over the runtime ones, so the script never relies on a mask to hold impd down.
[The restore runbook](../../runbooks/restore-geoff-cloud.md#2-roll-impds-database-back) gives the
steps and what a restore loses.

## Backups

impd backs each imp up to R2 with restic, under its own password, and a restore of imps runs through
impd ([the restore runbook](../../runbooks/restore-geoff-cloud.md#1-restore-imps-from-restic)). An
imp created with the backup opt-out stays out of every backup for its life. nixie creates each of
its sandboxes that way, so a forget in nixie leaves no copy in R2. The copies of impd's database sit
on the encrypted dataset `tank/cloud/imp-db-backups` on the pool, so a lost pool loses them with the
database. The pool itself has no backup of its own beyond what impd backs up.
