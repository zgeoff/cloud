# Identity and credentials

The owner, cloud services and imp guests prove who they are when they connect to different parts of
the cloud. Each application checks what a caller can do even after the caller connects to the
tailnet or signs in through a browser. When a guest makes an approved request, the credential broker
in impd adds the upstream credential outside the guest. A service that needs to tell guests apart
checks a signed imp identity as well as any shared credential it requires.

With a grant, one imp can use a named broker secret under that secret's rules. The audience is the
service a signed token is meant for. A verifier uses the trust document to check which public keys
belong to an issuer and when to stop trusting a retiring key.

See [Network traffic](./traffic.md) for how callers reach these checks and
[Coding sessions](../compute/coding-sessions.md) for how atc starts a guest with its selected
profiles.

## Credential issuers and stores

Tailscale issues tagged keys to enroll the host and imp-host as separate nodes. Each node enrolls
with a single-use key and keeps its own identity state for later connections.

The owner commits references to deployment credentials kept in 1Password. The deploy command
resolves the references with `op run`, and Pulumi passes cluster workload secrets through Kubernetes
Secrets. To decrypt Nixie's SOPS-encrypted inputs from the public checkout, supply the age key
separately at deploy time. systemd reads the atc daemon's root-only source files from encrypted host
storage and passes runtime copies to the daemon. Restart the daemon after changing a source
credential so systemd stages a fresh copy. See [Host storage](../data/host-storage.md) for the
mounts that make these copies available.

impd keeps broker secret values in private files and stores their bindings and grants in its
database. An upstream such as GitHub or ChatGPT issues its own credentials. impd can refresh an
OAuth credential for a configured secret, so the guest can keep using the same grant across
refreshes. impd owns the imp identity signing key. Pulumi reads the public trust document from impd
and deploys it to Pepys, so Pepys can verify signatures with the public keys alone. Distribute the
staged public key and its retirement information before the signer switches keys. Keep
`IMP_IDENTITY_ISSUER` stable because services use the issuer and imp ID together to identify the
sender.

## How Pulumi adopts the home server

The release and scheduled drift check use one prod stack. Each impd has its own provider and
[apply token](../../runbooks/home-server.md#give-pulumi-access). Both tokens need manage access to
every imp because a narrower token hides some resources. On home the provider uses the server's
tailnet proxy. An unreachable server fails the run.

The [home declarations](../../../infra/impd/create-home-impd.ts) prefix logical names with `home-`
and import by the names impd already knows. The two servers share seven bindings. Only home grants
the Grafana secret to its atc daemon. Each session controls its own guest grants.

An import can include an update. Since impd never returns a credential, Pulumi would send the vault
copy even when the live binding matches. During
[adoption](../../runbooks/home-server.md#manage-home-impd), Pulumi ignores those values and refuses
creates and updates before the provider can write. The first PR to change a resource must explicitly
allow the write. A reinstall must preserve the token files because importing a token cannot recover
its bearer credential.

## Owner and service access

Cloudflare Access checks the owner's email through a one-time PIN on the browser sign-in routes for
the atc gateway, the Pepys API and the boxxy door. On those routes, cloudflared checks the Access
token against the application's audience. On protected routes for machine clients, the application
checks tokens. An OAuth client can discover the service, exchange a code and call the service
without an Access browser session. impd handles the owner's passkey sign-in on its public MCP
endpoint.

Headless MCP clients can use service credentials tied to the service's public MCP URL. Pepys
configures read-only clients by digest. impd also limits a service client by imp name patterns. The
atc gateway gives its configured service clients different scopes. The owner provisions a separate
shared bearer for requests from the gateway to the atc daemon. Even with a valid gateway bearer, a
forwarded client gets an execution target only if the daemon finds that client in `principals`.

The boxxy server takes calls on the tailnet from the owner, the owner's lead agent and hq's deploy
job, each with a bearer token of its own. The server refuses a call that no token and no imp
identity names, and refuses the deploy job's token every procedure but `versions.put`. Pulumi
refuses two callers with the same token. The alert feed calls the server from inside its own pod as
`service:alert-feed`, with a token that Pulumi mints. The server lets that token call only
`item.list`, `item.why`, `history.pull`, `item.close` and `item.send`.

The owner's Claude Code reaches the server's MCP tools on the public door at
`boxxy.geoff.cloud/mcp`, with a scoped OAuth token that the door issued after the owner approved the
grant with a passkey. Every MCP call needs such a token. The server checks each call with its
middleware in this order: the owner, lead and deploy token check, then hq's imp door, then hq's
passkey middleware, which names a passkey sign-in `owner`, then the door's middleware. Only the
install's owner token can run `boxxy auth`, which manages the door's passkeys and clients: the
server refuses a token the door issued, with `door_token_refused`.

An agent in an imp on geoffcloud-ovh calls the server at `boxxy.imp.internal` with no token of its
own. impd's broker adds the imp's identity token, and hq's imp door names the caller that stack
config `boxxy.impCallers` gives the imp, by its issuer and id. The door checks the token against
impd's trust document, which the apply reads from impd and pins in the pod. It passes an unlisted
imp on unnamed, and the server refuses that call. The apply and the server both refuse an imp mapped
to `owner`, which only the owner token and a passkey sign-in act as. See
[Map an imp to a boxxy caller](../../runbooks/boxxy-imp-door.md) to add one.

Grafana's MCP server reads Grafana with a token of the `mcp-viewer` service account, whose role is
Viewer, and runs with its write tools off. The owner mints the token by hand, and Pulumi passes it
to the pod in a Kubernetes Secret and keeps it encrypted in the stack's state. The server asks its
own callers for no token, because the host admits only home-pc to it. Any process on home-pc can
therefore read Grafana's dashboards, metrics and logs, and the owner accepts this. To replace the
token, see
[Rotate or recover Grafana's MCP token](../../runbooks/observe.md#rotate-or-recover-grafanas-mcp-token).

boxxy's bug builds read Grafana through an MCP server of their own, which holds the same Viewer
token. This server asks each caller for a second token, which opens nothing but this server. impd's
broker on the home server adds that token, so neither token enters an imp. The logs and labels that
a build reads can hold text that an outsider wrote, and a build can push code and reach the web.
Only the build's prompt forbids it to act on that text or to publish what it read, and the owner
accepts this. Keep secrets out of the logs, because every bug build can read them.

stickybeak takes API calls with the owner's or the agents' bearer token, and its config holds only
the SHA-256 of each. Each token can call every procedure. An agent session on geoffcloud-ovh or the
home server calls the API at `stickybeak.imp.internal` with no token of its own, and impd's broker
adds the agents' token. Any device on the tailnet can open a preview link, and an imp can't reach
the tailnet, so an agent can't open one. stickybeak reaches impd with a token that manages only the
`previews` project. Pulumi creates the token and mounts it in the pod. See
[Operate stickybeak](../../runbooks/stickybeak.md).

A preview's imp gets only the impd secrets that its repo's entry in `stickybeak.repos` names. With
`nixie-preview-model`, the broker adds nixie's model credential to the preview's requests to
`api.anthropic.com`, so the preview never holds the key, but anything that runs in it can spend on
that credential. Only Anthropic's own limits cap that spend.

The boxxy server reaches the atc gateway as the `boxxy` service client, with a token of its own,
`boxxy-atc-token`. The gateway gives the client the read, spawn, message and kill scopes, and the
principal `service:boxxy` limits it to the one imp target of each cloud server's atc daemon. The
owner sees every session it starts in atc.

The boxxy server runs each of noslop's reviews through a worker, in an imp on geoffcloud-ovh. The
worker reaches impd with the `boxxy-reviews` token, which Pulumi makes and passes to the pod in its
Secret. The token manages only the `reviews` project, and can grant only `gh-read`, `codex-chatgpt`
and `claude-setup-token`. Each review's imp gets those three as broker grants, so it holds none of
their values. Like every impd token, this one also reads impd's list of secrets, which holds each
secret's name and hosts and an OAuth secret's sign-in claims, and impd records no audit entry for
that read. Any code in the pod can read the token, and so run imps in `reviews` that use all three
secrets. The owner accepts this.

The server's `noslop post` and `noslop check` commands run as the server's own user in its pod, so
any code there can read the server's variables through `/proc/1/environ`. A session that the atc
plug-in starts runs on the atc daemon's host, outside the pod, and can't read them. Those variables
hold the caller tokens, the keys of the boxxy, noslop and `zgeoff-agents` GitHub Apps, the atc
service token and the `boxxy-reviews` impd token.

The server mints its read-only GitHub token from the `zgeoff-agents` key, which can mint a token
with every permission the App's installation holds, write included. The environment of each `noslop`
command holds the noslop App's keys. Code in a `noslop` command can also read the `zgeoff-agents`
key from `/proc/1/environ`, and so reach GitHub write access. The owner accepts this. An evaluator
can't read the variables, because it runs in a bubblewrap sandbox with a `/proc` of its own. See
[Operate Boxxy](../../runbooks/boxxy.md#what-holds-what) for the items that hold each credential.

The boxxy pod runs with an `Unconfined` seccomp profile and an unmasked `/proc`, in its own user
namespace, in a namespace that enforces the `privileged` Pod Security level. Code in the pod can
therefore make every system call the kernel allows a non-root user, which widens what it can do to
the host's kernel. The owner accepts this, so that each evaluator, including a draft's, runs in a
bubblewrap sandbox with no network and none of the pod's files but `/usr`, the runtime and the
install. For why the pod needs these settings, see
[Operate Boxxy](../../runbooks/boxxy.md#how-the-server-runs).

k3s issues tokens for the `nixie-verify` service account, whose role permits specific workload reads
and a GET through the Kubernetes Service proxy. The API server strips the Kubernetes bearer before
proxying. Nixie still requires its own session token for protected API calls.

## Guest grants

```mermaid
flowchart LR
    Launcher["Guest launcher"] -->|Requests grant| Impd["impd"]
    Impd -->|Stores grant| Broker["Credential broker"]
    Guest["imp guest"] -->|Makes request| Broker
    Broker -->|Adds credential| Service["Receiving service"]
```

Use an atc auth profile to select a named impd secret and configure the guest client to use the
broker. Before starting a session that uses the broker, atc checks that its impd credential can make
the requested grants. atc and Nixie can grant access within their assigned guests. For each
restricted launcher, impd enforces its management scope, imp name patterns and list of permitted
secrets.

geoffcloud-ovh's atc daemon resolves a private workspace's branch on the host, and clones it there
when the imp's own clone fails. It does both with a read-only token of the `zgeoff-agents` GitHub
App, which the guest never sees. A timer on the host mints the token from the App key, which the
host keeps in a file only root reads. Only the daemon's git hands the token on, and only to
`https://github.com`. The key can mint a token with every permission the App's installation holds,
write included, so root on the host can reach GitHub write access. The owner accepts this. See
[Check the daemon's GitHub token](../../runbooks/atc-gateway.md#check-the-daemons-github-token).

The broker identifies the guest from its connection and checks the grant against the destination and
any method or path filter before attaching the upstream credential. A guest can open an ordinary
tunnel to a public host without a grant if the egress policy allows it. When you add a vault item,
check which guests can read it through a 1Password Connect grant. The broker attaches the Connect
bearer, and the guest gets the item's value if the read is authorized. For example, a session can
read its upload bearer this way and send it to the files API.

To give a guest GitHub access through the `zgeoff-agents` GitHub App, grant it one of the App's two
role secrets in impd. Each role is a `github-app` secret with its own copy of the App's private key
and its own permission list, as
[impz decision record 0004](https://github.com/zgeoff/impz/blob/main/docs/decisions/0004-github-app-roles-are-secrets.md)
decides. impd mints installation tokens from the key and sends them to the hosts of the `github`
preset. In each grant of a role secret, name one owner and the repositories it covers, and give a
guest only the repositories it needs. impd finds the App's installation on the grant's owner, so the
secrets pin no installation, and one secret serves every account the App is installed on. Keep the
table below in step with the bindings in
[`infra/impd/build-impd-secret-specs.ts`](../../../infra/impd/build-impd-secret-specs.ts).

| Secret     | Permissions                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------- |
| `gh-read`  | contents, pull requests, issues, checks, statuses and metadata: read                               |
| `gh-build` | contents, workflows, pull requests and issues: write; actions, checks, statuses and metadata: read |

A guest with `gh-build` can push a workflow to a branch, and it runs there before anyone reviews it,
with the repository's own secrets. Keep each deploy and release secret in an environment that only
`main` can use.

On the atc daemons of geoffcloud-ovh and the home server, the `boxxy-read` agent selects the
`github-read` profile, which grants `gh-read` on every repository of the session repo's owner that
the App's installation covers. The `boxxy-build` agent selects the `github-build` profile, which
grants `gh-build` on the session's own repository alone. The home server also has the
`boxxy-build-bug` agent for bug builds, which adds the `grafana` profile and leaves out the vault
that 1Password Connect serves. Keep `gh-read` and `gh-build` on the grantable list of each daemon's
impd token, and `grafana-mcp-agents` on the home server's, so that atc's check before a session
passes. [`scripts/atc-cloud-grantable.ts`](../../../scripts/atc-cloud-grantable.ts) holds the list
of geoffcloud-ovh's token, `atc-cloud`. For the home server, see
[home impd](../../../infra/impd/create-home-impd.ts).

A session on the home server reads 1Password Connect, sends its logs to pepys ingest and calls the
stickybeak API, and a bug build reads Grafana. All four services run on geoffcloud-ovh. The requests
to each pass through two relays, one on each server. The home server's relay takes them from its
broker, and geoffcloud-ovh's takes them only from the home server's tailnet address, on a port that
serves only that service. While geoffcloud-ovh is down, a session there can't use any of them.

Changing a role's permissions rebinds the role's secret, which revokes the secret from every imp.
Pulumi declares both servers' copies. Before rotating either key,
[prepare the home rotation](../../runbooks/home-server.md#rotate-a-home-secret). Both roles take
their key from the `zgeoff-agents-github-app` 1Password item, and Pulumi passes the same item to the
boxxy server. To replace the key, update that item in `cloud-deploy`, as
[Rotate stack credentials](../../runbooks/prod-apply.md#rotate-stack-credentials) says.

Rotate a secret's value under the same binding to preserve existing grants. If you change where or
how the broker sends a credential, you change the binding. When you explicitly rebind the secret,
impd drops the old grants, so changing a broker upstream can interrupt guests even if the credential
value stays the same.

## Proof at the receiving service

On requests that use a credential, the broker strips guest-supplied identity headers. If the binding
requires identity, impd adds a short-lived signed `imp-identity` token for the requested host.
Before using the signed imp ID, the verifier checks the signature, confirms it trusts the issuer and
key, and checks the audience and time bounds. Pepys requires the telemetry bearer and signed imp
identity for guest logs. The Pepys forwarder route uses signed proof with a separate audience and
trust set, so forwarders can't claim a guest identity.

stickybeak and Pepys verify GitHub's signature against the request body before trusting a delivery.
The files API compares bearer digests to assign the owner or agent role. Anyone with a file's
unguessable link can download it. Agents can look up and remove agent uploads. An agent gets the
same missing response for an owner's upload as for an unknown ID. See
[Uploaded files](../data/uploaded-files.md) for the lifetime of a download link.
