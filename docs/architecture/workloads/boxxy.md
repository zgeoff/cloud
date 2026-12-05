# The boxxy server

The boxxy server decides which task the fleet of coding agents works on next, and measures what each
task costs. It runs in k3s as one pod in the `boxxy` namespace, with its SQLite store on its own
volume, and a nightly job backs that store up to R2 once the backup is configured. The server
belongs to [zgeoff/boxxy](https://github.com/zgeoff/boxxy), which publishes it to npm as
`@boxxy/server`; this repo builds the image and runs it.

## The listeners

The server opens two listeners, each with its own Service, and a third, the public door, when stack
config `boxxy.publicDoor` is set:

| Listener | Port | Reached through                                   | Serves                                         | Token                             |
| -------- | ---- | ------------------------------------------------- | ---------------------------------------------- | --------------------------------- |
| owner    | 8090 | the `boxxy` Service, no fixed address             | `/healthz`, `/rpc`, `/mcp`                     | none                              |
| worker   | 8091 | the `boxxy-worker` Service, on a pinned ClusterIP | `/rpc`, `/mcp/session`                         | the worker token on every request |
| door     | 8092 | the boxxy tunnel's sidecar, on the pod's loopback | `/mcp`, the OAuth routes and the sign-in pages | an OAuth access token on `/mcp`   |

The owner listener takes no token, so it gets no route: no Ingress, tunnel or tailnet name points at
it, and the owner reaches it with a port-forward over SSH
([the runbook](../../runbooks/boxxy.md#reach-the-owner-listener)). Its ingress NetworkPolicy admits
no pod to either port, and admits only Prometheus to the rules sidecar's metrics port. A
port-forward still reaches the owner port, since it connects on the pod's own loopback, which no
NetworkPolicy filters.

A worker session runs in an imp, which reaches neither the tailnet nor the cluster. It calls a
made-up host, the broker host in the shared constants, and impd's credential broker sends the
request to a relay on the host, which dials the `boxxy-worker` Service at its pinned ClusterIP. The
broker adds the worker token and the session's imp identity token, so the session holds neither. The
atc daemon's `boxxy` auth profile gives a boxxy session `BOXXY_URL=https://boxxy.imp.internal`, and
the daemon's `boxxy` agent loads the boxxy hook plug-in. The `boxxy` agent also sets git's author
and committer to the owner's GitHub login, because the worker image has no git config. No pod
reaches port 8091: kube-router admits the node's own addresses before any policy, so the relay still
passes, and the Service's policy needs no `ipBlock`. The worker Service carries the worker port
alone, so the relay's address never leads to the listener with no token.

The owner and worker listeners refuse with 403 a request with an `Origin` header, or a
`Sec-Fetch-Site` header other than `none`, so a proxy in front of either must add neither.

## The public door

The owner's hosted assistant must reach the owner's MCP tools from anywhere, and the owner listener
is private, so the server opens the door
([boxxy's decision record 0018](https://github.com/zgeoff/boxxy/blob/main/docs/decisions/0018-public-owner-mcp.md)).
The door serves those tools behind its own OAuth server, and never `/rpc` or `/healthz`
([boxxy's API and auth](https://github.com/zgeoff/boxxy/blob/main/docs/design/boxxy/v1-api-and-auth.md#the-public-door)).

With stack config `boxxy.publicDoor`, the Pulumi program makes a tunnel of the door's own, runs its
connector as a sidecar in the server's pod, and writes the door into the configuration file on the
pod's loopback address. It points the host of `publicURL` at the tunnel, and fronts the door's
sign-in pages with an owner-only Access application
([the boxxy tunnel](../network/public-ingress.md#the-boxxy-tunnel)). The sidecar connects to the
door from `127.0.0.1`, so `trustForwardedFrom` lists that one address: the door then labels the
`CF-Connecting-IP` header of a request from the sidecar as trusted in its security lines.

The door keeps its OAuth state, which holds the owner's passkeys, clients, grants and tokens, in
`/data/boxxy-auth.db` beside the store, with mode 0600. The owner enrolls a passkey and adds each
client with `boxxy auth` commands on the owner listener
([the runbook](../../runbooks/boxxy.md#turn-on-the-public-door)).

With `boxxy.publicDoor.serviceClientDigests`, the door also signs in service clients, such as a
`bun verify` run, with no person present. Pulumi writes a service-token file to a ConfigMap, the
Pulumi resource `boxxy-service-tokens`: the door's `/mcp` resource and, for each client, the read
scope and the sha256 digest of its secret. The file holds no secret. The pod mounts the ConfigMap
whole at `/service-tokens`, with no `subPath`, and the configuration file's
`publicDoor.serviceTokensFile` names the file there; the digests stay out of the configuration file.
The ConfigMap has no fixed name, so a change of digests replaces it and rolls the pod. A client's
secret starts `boxxy_svc_` and lives in the client's own vault
([the runbook](../../runbooks/boxxy.md#add-a-service-client)).

## Configuration and secrets

Pulumi writes the server's configuration file into a ConfigMap, mounted at `/etc/boxxy/config.json`.
Pulumi sets the listeners, the store at `/data/boxxy.db`, the rules checkout at
`/rules/root/current` with ref `git-sync`, and the atc address: the `/mcp` route of the atc
gateway's Service, with the gateway's public host, so stack config `boxxy` needs stack config
`atcGateway`. The gateway answers only a request whose `Host` is its public host, and the Service's
DNS name is not that host, so the server sends the public host, which Pulumi takes from stack config
`atcGateway.publicURL`. Stack config `boxxy` sets the rest: the runner ID, the trusted folders of
each worker target, and the spawn target. The spawn target's repos, each a folder or a git source,
come from the secret stack config `boxxySpawnRepos`, because a repo's name can be private and this
repo is public. Pulumi then marks the whole file a secret, so a preview shows no line of it, and an
error about the repos names none of them. The file holds no token: a private repo's git source
carries `credentialRef: { name }`, the name of the atc daemon's environment variable that holds the
clone token, which the server passes to atc's spawn. The namespace's egress deny refuses only the
tailnet and Podman's subnet, so the calls to the gateway's Service, to pepys's Services and to
GitHub on 443 need no egress allow. The NixOS check `network-policy` shows the server's pod reach
pepys ingest and the pepys API.

Three sections of stack config `boxxy` are optional. With `pepys: { environment }`, the file gets a
`pepys` section: the boxxy route of pepys ingest and the oRPC route of the pepys API, at their
Services, which needs stack config `pepys`. The server then sends its facts there and reads its two
reports there. pepys ingest and the pepys API must admit the server's pod, which their own policies
decide. With `github: { baseUrl }`, the server links and watches the pull requests of its repos. It
merges one only through a merge step in the rules, which the live rules run after a review passes.
The pod has no broker to add a GitHub credential, so the server calls GitHub as the boxxy App, with
keys from `.env`. With `publicDoor: { publicURL, trustForwardedFrom }`, the server serves
[the public door](#the-public-door); its tunnel's token needs no item in `.env`, because Pulumi
reads it from Cloudflare.

Before the release that moves its atc calls to MCP, the server calls `/rpc` and sends no `Host`
override, and the gateway refuses both. Run an image built from that release or a later one.

Two tokens reach the pod as variables from a Secret with no fixed name, so a new token rolls the
pod. The others come from the same Secret when their section is set:

- `BOXXY_WORKER_TOKEN`: the bearer token the broker adds to every worker call. The broker holds the
  second copy.
- `BOXXY_ATC_TOKEN`: the bearer token the server sends to the atc gateway, as an atc service token
  (`atcs_` and 32 or more characters). The gateway reads it from a file that Pulumi builds from the
  same variable ([service tokens](./atc-gateway.md#service-tokens)), and the server is the principal
  `service:boxxy` at the atc daemon.
- `BOXXY_PEPYS_SIGNING_SECRET`, with `pepys`: the key that signs each batch of facts. pepys ingest
  reads the same item.
- `BOXXY_GITHUB_APP_CLIENT_ID`, `BOXXY_GITHUB_APP_PRIVATE_KEY` and
  `BOXXY_GITHUB_APP_INSTALLATION_ID`, with `github`: the boxxy App's keys, from which the server
  mints the installation token of every GitHub call. The App's installation must cover every repo in
  `boxxySpawnRepos`. The deploy refuses `github` without all three, and refuses a key of a shape the
  server would refuse at start: a client ID with whitespace, an installation ID that is not a
  number, or a private key that is not RSA.
- `NOSLOP_GITHUB_APP_ID`, `NOSLOP_GITHUB_APP_PRIVATE_KEY` and `NOSLOP_GITHUB_APP_INSTALLATION_ID`,
  while `spawn.agents` scopes an agent to the review phase: the noslop App's keys, which the review
  gate checks and posts each review with. Only this pod holds them, never a session. The deploy
  refuses a review agent without all three or without `github`, because the server then rejects
  every review close-out.
- `BOXXY_ATC_NOTICE_TOKEN`, while `.env` holds the variable: the atc service token the server sends
  each notice with. A notice tells the owner that an item is on hold, and goes to the notice
  session, one session on the owner's PC. The token holds the `message` scope alone. A second atc
  daemon runs on the owner's PC, and the server is the principal `service:boxxy-notices` there. That
  daemon grants the principal the target `local`, where the notice session runs. The deploy refuses
  a notice token that equals another boxxy token. The deployment never passes the server the notice
  session's ID. The notice session registers the ID that the atc gateway reaches it by, and the
  server stores that ID. The server refuses to start with a session ID in the variable
  `BOXXY_ATC_NOTICE_SESSION`, so the Secret never holds one
  ([send notices to the owner](../../runbooks/boxxy.md#send-notices-to-the-owner)).

## The rules

The live rules are in the public rules repository,
[zgeoff/boxxy-rules](https://github.com/zgeoff/boxxy-rules). A native sidecar in the server's pod,
`rules-sync`, runs the git-sync release that `images/boxxy/versions.env` pins as `GIT_SYNC_IMAGE`.
It clones the repository's `main` over HTTPS with no credential, on the period its arguments set,
into `rules/` on the `data` volume. The server loads each new commit on its next tick, with no
deploy. For what the sidecar does when a sync fails, see boxxy's
[rules repository design](https://github.com/zgeoff/boxxy/blob/main/docs/design/boxxy/rules-repository.md).

The image holds no rules. The server mounts the `rules/` folder read-only at `/rules`, and trusts
the sidecar's files, which another uid owns, through the `safe.directory` variables. The server
starts only once the sidecar's startup probe finds the first checkout. Prometheus scrapes the
sidecar's sync counters, and BoxxyRulesStale fires while no fetch succeeds.

The review phase runs the `review-run` recipe on the atc agent `boxxy-review`, the one agent whose
broker profile holds the read-only clone token. Stack config `boxxy.spawn.agents` scopes it to the
review phase, and `boxxy.spawn.phases.review.requireScopedAgent` makes every review recipe name it,
so the server loads the rules only when review recipes alone name it. For the rules of both fields,
see boxxy's
[sessions doc](https://github.com/zgeoff/boxxy/blob/main/docs/architecture/work/sessions.md#who-holds-a-credential).
The image test starts the server with the same scope on rules of its own, in
`images/boxxy/test-rules/`, so it never checks a commit of the rules repository: when a commit
breaks the pairing, the server refuses it and keeps the rules in force.

## The caller proof

Every session and hook call needs a proven caller: the server checks the imp identity token that the
broker signs, against a trust document for each impd that signs. The trust documents are one
`<issuer>.json` per impd. The program writes the cloud host's, `geoffcloud.json`, from impd's API at
each apply, so apply by hand from `main`, as
[Rotate a credential](../../runbooks/workflows.md#rotate-a-credential) says for impd's identity keys
right after a rotation of impd's keys: the `release` job of the `Main` workflow applies only a new
commit, and until the apply, both refuse tokens signed with a new key. Documents of other impds go
in `deploy/boxxy/issuers/`, as `impz identity jwks` prints them. Pulumi mounts every document at
`/etc/boxxy-issuers` and writes that folder, with the broker host as the audience, into the
configuration file. The program fails while stack config `geoff-cloud:impd` is not `'true'`, so the
server never deploys without the cloud host's keys.

## Backup and restore

The `boxxy-backup` CronJob exists only when the backup's repository and credentials are configured,
and the server deploys without it otherwise. It runs nightly in the atc gateway's backup image,
whose own entrypoint copies every `*.db` in the volume, the door's auth database included, with
SQLite's online backup, checks each copy's integrity, and takes one restic snapshot into the `boxxy`
repository in R2. The snapshots carry that image's `atc-gateway` tag and host.
`deploy/boxxy/restore-job.yaml` restores every database from a snapshot while the server is stopped.
The backup and the restore run as the server's user, so they can read and write the auth database.
[The runbook](../../runbooks/boxxy.md) covers both.

## Deployment

The `images` job of the `Main` workflow compiles `deploy/boxxy/server.ts` and the `@boxxy/server`
version that `package.json` pins into one binary and tests it, and the `store-images` job publishes
the image from `main` to GHCR as `ghcr.io/zgeoff/cloud-boxxy:<commit>`. The image builds on the base
that `images/boxxy/versions.env` pins, which carries git, since the server reads a rules checkout
through git. The Pulumi program deploys the server only when stack config `boxxy` is set, so the
deploy needs the owner's change to stack config. The pod runs as uid 65532 on a read-only root
filesystem with every capability dropped. A small memory-backed `/tmp` takes the temp file SQLite
writes for a statement journal; its pages count against the container's memory limit.
