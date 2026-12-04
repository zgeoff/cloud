# pepys

pepys is the owner's personal data hub. Its ingest takes signed deliveries and stores them as facts
in a log, its host runs the deployment's consumers over that log into a store, and its API serves
the store. The cluster runs it in the namespace `pepys` once stack config `pepys` is set. Two routes
are public: the GitHub webhook route of ingest, and the API's MCP and OAuth paths while stack config
`pepys.apiHostname` is set. Two routes can answer on the tailnet: the API's every path, `/rpc`
included, while stack config `pepys.tailnetHostname` is set, and ingest's `/forwarded/v1/logs` while
stack config `pepys.forwarder` is set. Sessions in imps reach ingest through a relay on the host, as
[the telemetry path from a session](#the-telemetry-path-from-a-session) explains. Everything else
stays inside the cluster.

## Processes

| Workload       | Kind                   | Image                         | Reads                                   |
| -------------- | ---------------------- | ----------------------------- | --------------------------------------- |
| `pepys-garage` | StatefulSet, 1 replica | Garage, by its publisher      | its config from a ConfigMap             |
| `pepys-s2`     | Deployment, `Recreate` | s2, by its publisher          | the `facts` bucket in Garage            |
| `pepys-ingest` | Deployment             | `cloud-pepys`                 | s2-lite, the route secrets              |
| `pepys-host`   | StatefulSet, 1 replica | `cloud-pepys`, two containers | s2-lite; the API reads the host's store |
| `pepys-backup` | CronJob, 04:00 UTC     | rclone, by its publisher      | the buckets its config lists            |

[`pepys-workloads.ts`](../../../infra/shared/pepys-workloads.ts) holds each name, port and
in-cluster URL. [`pepys-images.ts`](../../../infra/shared/pepys-images.ts) pins the three images
from their publishers, the same Garage and s2 builds that the pepys repo's test stack runs.

Garage starts with `--single-node`, which assigns its layout on the first start, and with
`--default-bucket`, which creates the `facts` bucket with s2-lite's key on it. Garage's secrets and
that key reach it through the environment, so [`garage.toml`](../../../deploy/pepys/garage.toml)
holds no secret. Garage, the host's store and their volumes use `local-path-retain`, so a deleted
claim keeps its data.

The host runs `pepys-host run --up`, which deploys each consumer that `/modules/consumers.json`
lists before it tails the streams. The API runs in the same pod and reads the store files that the
host writes. [The API's public route](#the-apis-public-route) covers the volume the API adds for its
OAuth server. Ingest and the API listen on `0.0.0.0`, because each listens on 127.0.0.1 unless told
otherwise, and no Service reaches a loopback listener.

## The image

`cloud-pepys` holds three binaries and the consumer modules. The deployment that it builds lives in
`deploy/pepys`: `deployment.ts`, the entry files `ingest.ts` and `api.ts`, and a `package.json` with
the `@pepys/*` packages and `@boxxy/pepys`. That folder installs on its own, apart from the repo's
workspaces, with its own `bunfig.toml` and lock, so the root type check and lint leave its
TypeScript out, and `bun run check:pepys-deployment` installs and type-checks it.

The deployment lists three plug-ins: GitHub and telemetry, from the `@pepys/*` packages, and boxxy,
from `@boxxy/pepys`. The boxxy plug-in takes the facts that the boxxy server records about its work
items, on a route of its own. It folds them into its own tables with one consumer, and adds two
queries to the API: what an item cost to land, and how long it spent in each step. Those queries
read the tables of the GitHub and telemetry consumers too, so `deployment.ts` passes those consumers
to the function that builds the boxxy plug-in.

[`write-pepys-image-context.sh`](../../../scripts/write-pepys-image-context.sh) writes the build
context, after `bun install --frozen-lockfile` in `deploy/pepys`:

1. It checks `ingest-routes.json` against the deployment, as [Routes](#routes) says, and stops on a
   difference before it downloads or builds anything.
2. It downloads the host binary of the release that
   [`images/pepys/versions.env`](../../../images/pepys/versions.env) pins, and checks the binary
   against the release's `SHA256SUMS` and against the pin.
3. It runs `pepys build` on the deployment file for the modules.
4. It compiles the two entry files with
   [`compile-entries.ts`](../../../deploy/pepys/compile-entries.ts).

The `@pepys/*` packages in `deploy/pepys/package.json` carry the release set in `PEPYS_RELEASE` in
`images/pepys/versions.env`, so the binaries and the modules come from one release.
[`collect-pepys-version-mismatches.test.ts`](../../../scripts/collect-pepys-version-mismatches.test.ts)
fails when a package version differs from the release. `@boxxy/pepys` carries boxxy's own version
and takes `@pepys/kit` as a peer, so the plug-in and the deployment share one copy of the kit. To
bump the release, follow [the pepys runbook](../../runbooks/pepys.md#bump-the-pepys-release).

The compile embeds Turso's native addon in the API. Turso's loader reaches the addon through
`createRequire`, which `bun build --compile` does not follow, so the compile script drops that call,
and fails when a Turso release no longer holds it. At start the API writes the addon to `/tmp` and
loads it from there, so the API's `/tmp` must allow exec. An emptyDir does; Docker's `--tmpfs` does
not, unless it is mounted with `exec`.

`bun run test:pepys-image` writes that context, builds the image from it and runs its suite on the
image: it runs as nonroot, each program is a 0555 file that root owns, and the modules are readable
by that user, owned by root and writable by no one. The `images` job of the
[`Main` workflow](../../../.github/workflows/main.yml) runs the test on each run, and on each push
to `main` the `store-images` job pushes the image that the test ran, with no second build, as
`ghcr.io/zgeoff/cloud-pepys:<release>-<commit>`. The `pin-atc-gateway-images` job opens the pull
request that pins its digest in the stack config's `pepys.image`.

## Routes

[`deploy/pepys/ingest-routes.json`](../../../deploy/pepys/ingest-routes.json) lists ingest's routes,
each marked `public` or `private`, and the secret variables ingest reads: each receive route's
secret and each pull path's `env`. It must match the deployment's plug-ins, and
[`check-pepys-routes.ts`](../../../scripts/check-pepys-routes.ts) checks that it does. The Pulumi
program cannot load the plug-ins, so it reads this file instead.

The shared tunnel carries the `public` routes to ingest at `pepys-webhook.geoff.cloud`, by one path
pattern anchored at both ends. It answers 404 on every other path of that host. Ingest checks the
signature of every GitHub delivery.

The telemetry routes are `private`, so the tunnel never forwards them. The telemetry relay on the
node and the boxxy server's pod reach them, and nixie's Traefik reaches `/forwarded/v1/logs` while
[the forwarders' route](#the-forwarders-tailnet-route) is on. Ingest refuses a telemetry export
without a proven sender. On the session route, the trust documents of the sender proof are the JSON
files of a ConfigMap, which mounts at `PEPYS_IMP_IDENTITY_ISSUERS`, and the audience is the stack
config's `pepys.impIdentityAudience`, `pepys.imp.internal`. The program writes `geoffcloud.json`
into it from impd's API, the public keys of the issuer `geoffcloud`, and adds the JSON files of
`deploy/pepys/imp-issuers/` for other imp hosts. Pepys fails to deploy while stack config
`geoff-cloud:impd` is not `'true'`. Ingest accepts an export whose identity token one of those
issuers signed for that audience, and refuses every other export on that route. The forwarders'
route has trust documents of its own, as
[the forwarders' tailnet route](#the-forwarders-tailnet-route) says. An invalid document stops
ingest at start.

The boxxy route, `/boxxy/facts`, is `private`. It takes a batch of facts whose body the sender
signed with `PEPYS_BOXXY_SIGNING_SECRET`, and ingest answers 401 to a batch with no signature or a
wrong one. The signature is the route's only check: unlike a telemetry export, a batch needs no
proven sender, so each holder of the secret can write boxxy facts. A pod reaches the route only when
ingest's network policy admits that pod, as [Network policies](#network-policies) says.

The ingest Service has a pinned ClusterIP, `pepysIngest` in
[`constants.json`](../../../packages/topology/constants.json), so a relay on the host can dial it.

### The API's public route

The API serves typed queries under `/rpc`, which check no credential, and serves MCP at `/mcp`
behind its own OAuth 2.1 server. While stack config `pepys.apiHostname` names a host, such as
`pepys.geoff.cloud`, the shared tunnel carries that host's MCP and OAuth paths to the API's Service.
[The pepys API's route boundary](../network/public-ingress.md#the-pepys-apis-route-boundary) lists
the paths. Every other path gets the tunnel's 404, so the tunnel never carries `/rpc`. Cloudflare
Access fronts the sign-in pages for the owner, and the owner's passkey signs the owner in behind it.

`pepys.apiHostname` turns on these together, and the route has no other part:

- the API's settings `PEPYS_API_PUBLIC_URL`, the host's `https://` origin, and `PEPYS_AUTH_DIR`,
  `/auth`. The API exits at start with a public URL and no auth folder, so the program sets both or
  neither;
- the claim `pepys-auth`, on `local-path-retain`, mounted at `/auth` in the API's container only. It
  holds `mcp-auth.db`, the OAuth server's clients, grants, token hashes and the owner's passkey. The
  claim stands alone because a live StatefulSet refuses a new claim template, and adding one would
  replace the StatefulSet;
- the rule in the host pod's network policy that admits the shared tunnel's cloudflared to the API's
  port;
- the tunnel's two rules, the Access application and the proxied record of the host.

The Pulumi program refuses `pepys.apiHostname` with a `pepys.image` older than pepys 0.3.0. An older
API serves `/mcp` to any caller, so a public route to it would open every query to the internet. Set
the field in the pull request that pins a 0.3.0 or later image.

The backup leaves `mcp-auth.db` out, as pepys decides in its design: a lost database costs one
passkey enrollment and one sign-in per client, and the retaining class keeps the volume when its
claim goes. To turn the route on, enroll the passkey and add a client, follow
[the API runbook](../../runbooks/pepys-api.md#turn-on-the-apis-public-route).

A service client signs in at `/mcp` with a secret, with no person present, and gets the read scope.
Stack config `pepys.serviceClientDigests` maps each client's name to the sha256 digest of its
secret, which the API reads from a ConfigMap as its service-token file. A digest is no secret. The
mount has no `subPath`, because a `subPath` mount keeps the first copy of the file. To add a service
client, follow [the API runbook](../../runbooks/pepys-api.md#add-a-service-client).

### The API's tailnet route

While stack config `pepys.tailnetHostname` names a host, such as `pepys-api.geoff.cloud`, a tailnet
device reads every query at `/rpc` on that name. The Pulumi program refuses the setting when it
equals ingest's webhook name or the API's public name, or when the
[exposure registry](../network/firewalls.md#the-exposure-registry) has no `tailnet-hostname` entry
for the name.

nixie's Traefik serves the name, because it holds the node's port 443 on the tailnet address and a
second controller could not bind that port. The Pulumi program adds the `pepys` namespace to the
namespaces that Traefik watches, and so refuses `pepys.tailnetHostname` without stack config
`nixie`. Traefik's ClusterRole already reads Services, EndpointSlices and Secrets in every
namespace, so Traefik gains no permission. `pepys.tailnetHostname` turns on these together:

- the Ingress `pepys-api-tailnet` in the namespace `pepys`, which sends every path of the name to
  the API's port, 8081;
- a Let's Encrypt certificate for the name from nixie's account. A Pulumi apply issues it, and an
  apply near its expiry renews it, as [nixie's](./nixie.md#the-route-in) is renewed;
- a DNS-only A record at the node's tailnet address, so the name answers on the tailnet only;
- the rule in the host pod's network policy that admits Traefik to the API's port.

`/rpc` checks no credential, and the tailnet policy gives port 443 on the node to each member's
device, so each of those devices reads every query. While the public route is on, the API answers
`/mcp` and the OAuth paths only for the public name in `Host`, so they answer 403 on the tailnet
name. While it is off, the API serves `/rpc` alone. Traefik serves no route for the public name, so
a tailnet request that names it gets Traefik's 404 and never reaches a sign-in page. To turn the
route on, check it or turn it off, follow
[the API runbook](../../runbooks/pepys-api.md#turn-on-the-apis-tailnet-route).

### The forwarders' tailnet route

A telemetry forwarder runs on the owner's PC, outside impz, and sends the PC's OpenTelemetry logs to
ingest's sender route, `/forwarded/v1/logs`. Ingest checks only an identity token that the PC's own
ES256 key signed. The route has no shared token, so it answers on the tailnet only. For what a
holder of the key can write, see pepys's
[forwarder architecture](https://github.com/zgeoff/pepys/blob/main/docs/architecture/plug-ins/telemetry-forwarder.md#identity-and-install).

Stack config `pepys.forwarder` holds the route's `hostname`, `pepys-forwarder.geoff.cloud`, and the
`audience` that a forwarder's token must name, `pepys.forwarder.internal`. The Pulumi program
refuses an audience equal to `pepys.impIdentityAudience`, a hostname that another pepys route has, a
hostname with no `tailnet-hostname` entry in the exposure registry, and the setting without stack
config `nixie`. `pepys.forwarder` turns on these together:

- ingest's `PEPYS_TELEMETRY_FORWARDER_AUDIENCE`, and `PEPYS_TELEMETRY_FORWARDER_ISSUERS`, the folder
  where a ConfigMap mounts the JSON files of `deploy/pepys/forwarder-issuers/`. The folder holds the
  forwarders' trust documents and no other file. It sits beside the imps' folder,
  `deploy/pepys/imp-issuers/`, never inside it;
- the Ingress `pepys-forwarder-tailnet`, which sends only the exact path `/forwarded/v1/logs` of the
  name to ingest's port, 8080. Traefik answers 404 on every other path, so none of ingest's other
  routes answers on the name. Traefik cleans a path such as `/a/../forwarded/v1/logs` before it
  matches the route, and sends ingest the cleaned path;
- three middlewares of Traefik's file provider, which the Ingress names. Traefik answers 429 past a
  fixed count of requests in flight, counted for the whole route, and 413 to a body over the
  telemetry path's limit, so the bodies that Traefik holds in memory have a bound.
  [`pepys-forwarder-middlewares.ts`](../../../infra/cluster/pepys-forwarder-middlewares.ts) holds
  the values;
- a certificate, and a DNS-only A record at the node's tailnet address, as for the API's tailnet
  route;
- the rule in ingest's network policy that admits Traefik to 8080.

Ingest reads the trust documents at start only. Pulumi names the ConfigMap, so a change to the
folder replaces the ConfigMap and rolls ingest. Ingest exits at start on a document that its loader
refuses, and on an issuer name or a key that both folders hold. The Pulumi program checks the folder
for each of these before the apply, and also refuses a document whose file name is not its issuer
name. To add a forwarder, follow
[Add a forwarder](../../runbooks/pepys-telemetry.md#add-a-forwarder).

### The telemetry path from a session

A Claude or Codex session in an imp reaches ingest without a tunnel. The atc daemon's
`pepys-telemetry` auth profile holds `telemetry.logs`, so atc points the log export of each session
that selects the profile at `https://pepys.imp.internal`, a made-up host that exists only inside
imp's broker
([the path and what holds the token](../../runbooks/pepys-telemetry.md#the-path-and-what-holds-the-token)).
The broker adds the bearer token and the imp identity token to each request, so the session holds
neither, and sends the request to the pepys relay on the host's address on Podman's bridge. The
relay dials the ingest Service at its pinned ClusterIP. Ingest's policy has no rule for the relay,
and the relay still passes: kube-router accepts a packet whose source is one of the node's own
addresses before it applies any policy, so the policy needs no `ipBlock`. Ingest then checks the
bearer token and the identity token as above. To set up the secret, follow
[the telemetry runbook](../../runbooks/pepys-telemetry.md#let-sessions-send-telemetry).

## Network policies

Each pod admits only its callers:

- Garage admits s2-lite and the backup on 3900.
- s2-lite admits ingest and the host.
- ingest admits the shared tunnel's cloudflared and [the boxxy server](./boxxy.md) on 8080, and
  nixie's Traefik too while [the forwarders' route](#the-forwarders-tailnet-route) is on. The boxxy
  server, which decides the next task of the fleet of coding agents, is the pod with the label
  `app: boxxy-server` in the namespace `boxxy`, and it sends its facts to `/boxxy/facts`. The policy
  matches a pod and a port, never a path, so an admitted pod reaches every ingest route. The tunnel
  forwards only the `public` routes. The boxxy server reaches the `public` routes and the telemetry
  routes too, and each route's own check still applies. Traefik reaches every route as well, so its
  Ingress alone keeps the forwarders' name to one path. A process on the node needs no rule, because
  kube-router admits the node's own addresses before any policy.
- The host's pod admits the boxxy server on 8081, the API's port, and the shared tunnel's
  cloudflared too while the API's public route is on. `/rpc` checks no caller, so the boxxy server
  reads every query under `/rpc`. `/mcp` needs an OAuth token and the public host's name in `Host`,
  so the boxxy server never calls it. The tunnel forwards only the public paths, so cloudflared
  never reaches `/rpc`. While [the tailnet route](#the-apis-tailnet-route) is on, a rule of its own
  admits nixie's Traefik on 8081: the pod labelled `app.kubernetes.io/name: traefik` in the
  namespace `nixie-ingress`. The policy never admits another pod to the API, and never admits a pod
  to another port of the host's pod. Without the tailnet route, a person reaches the API with
  `kubectl port-forward`.
- The backup admits no pod.

Unlike every other namespace, pepys denies all egress, because ingest takes traffic from the
internet. Its namespace sets `egress: 'deny-all'` in
[`cluster-namespaces.ts`](../../../infra/shared/cluster-namespaces.ts), so each pod dials only what
its own policy in
[`build-pepys-egress-policy-specs.ts`](../../../infra/shared/build-pepys-egress-policy-specs.ts)
lists:

- Garage dials nothing: it runs one node on a loopback RPC address.
- s2-lite reaches DNS and Garage on 3900.
- ingest reaches DNS, s2-lite on 8080, and the internet on TCP 443 for the GitHub API. The rule
  excludes the cluster's pod and Service ranges, the tailnet, Podman's subnet, the private ranges
  and link-local. It still allows the node's own public address on 443.
- The host and the API reach DNS and s2-lite. The host keeps no blob, so it never calls Garage.
- The backup reaches DNS, Garage, and the internet on TCP 443 for R2, by the same rule as ingest.

No pepys pod mounts a service account token, so none needs the Kubernetes API. DNS selects the
CoreDNS pods, because a policy sees the address after kube-proxy's DNAT. The
[network policy check](../../../nixos/checks/network-policy.nix) applies these policies in a VM.

## Secrets and the backup

Each workload reads its secrets from its own Kubernetes Secret, whose name Pulumi generates. When a
value changes, Pulumi replaces the Secret on the next apply, and Kubernetes rolls the workload.
[`load-pepys-inputs.ts`](../../../infra/inputs/load-pepys-inputs.ts) names each variable it reads
from the repo's root [`.env`](../../../.env). The backup variables are all or none: without them,
the cluster runs no backup.

The backup runs at 04:00 UTC each day, and copies each bucket to its own folder of an R2 bucket with
`rclone copy`, which never deletes a copied object. It copies Garage's buckets only. The consumer
modules need no backup, because they ship inside the `cloud-pepys` image that `pepys.image` pins by
digest, and the host's store needs none, because the host rebuilds it from the fact log.

The backup reads Garage with its own key, which can read each bucket the backup copies and write
none. `pepysWorkloads.backup.buckets` in
[`pepys-workloads.ts`](../../../infra/shared/pepys-workloads.ts) lists the buckets. When you add a
bucket there, grant the backup's key read on it too. Garage creates s2-lite's key at each start, but
it has no way to create a second key, so import the backup's key by hand, once and again after any
rebuild of Garage's data. Follow
[the backup runbook](../../runbooks/pepys-backup.md#give-the-backup-its-garage-key) to import it.

To deploy pepys the first time, follow
[the pepys runbook](../../runbooks/pepys.md#deploy-the-first-time).
