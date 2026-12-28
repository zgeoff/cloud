# Operate Boxxy

The boxxy server runs hq's deployment: it takes each work item through the flows that hq's
`deployment/` folder declares. It runs as the `boxxy` StatefulSet in k3s, on a retained local-path
volume that holds its SQLite store. The `boxxy-backup` CronJob backs the store up every night with
restic to a `boxxy` repository in R2. Set the stack config `boxxy` to deploy the server; while it is
unset, the server stays out of the cluster. See [traffic](../architecture/network/traffic.md) for
its routes, [identity and credentials](../architecture/network/identity-and-credentials.md) for its
callers, and [backup and recovery](../architecture/data/backup-and-recovery.md) for its backup.
Follow this runbook to deploy, sign in to, upgrade, back up or restore the server.

## How the server runs

`deploy/boxxy/` is the install: a package with its own lockfile that runs `@boxxy/server` as a
library, with the SQLite store at `/data/store.db`, the bundler, the built-in plug-ins
`worker-process`, `github`, `reporter-jsonl` and `sink-jsonl`, and hq's plug-ins
`@zgeoff/boxxy-atc`, `@zgeoff/boxxy-noslop`, `@zgeoff/boxxy-paths` and `@zgeoff/boxxy-pepys`, plus
`@zgeoff/boxxy-pepys-feed` when the stack has pepys. It refuses to start, naming each variable, when
one it needs is missing, before it writes anything to the volume. The server accepts drafts, as well
as versions that arrive through `versions.put`. Each version's evaluator, including a draft's, runs
in a bubblewrap sandbox that the install passes to the server. In the sandbox, the evaluator has no
network and sees only a fresh `/proc`, `/dev`, an empty `/tmp`, and read-only `/usr`, the Bun
runtime and `/opt/boxxy`. Keep secrets out of those folders, because a draft can read every file the
sandbox binds.

While stack config `boxxy.publicDoor` is set, the install also serves the server's MCP tools on a
public door at `https://boxxy.geoff.cloud/mcp`, for the owner's Claude Code and nixie. Every MCP
call there needs a scoped token that the door issued. In the `boxxy-env` Secret, set
`BOXXY_DOOR_PUBLIC_URL`, a bare https origin with no path, and `BOXXY_DOOR_PORT` together, or set
neither: the install refuses to start, naming the other, when only one is set. The door,
`@boxxy/auth-oauth`'s OAuth server on that port, keeps its database on the boxxy volume at
`/data/door/mcp-auth.db`, which the nightly backup leaves out, so a restore never rolls back a
passkey or a revocation. The door lifts the idle timeout on `/mcp` requests, so a long tool call
finishes.

The shared tunnel reaches the door through the `boxxy-door` Service. It passes `/mcp`, the OAuth
token and revoke paths and the `.well-known` metadata straight through, and puts the browser sign-in
pages behind the owner-only Cloudflare Access application. The server runs each call, through the
door or on the tailnet, through its middleware in this order: the owner, lead and deploy token
check, then [hq's imp door](./boxxy-imp-door.md), which identifies each imp that stack config
`boxxy.impCallers` lists, then hq's passkey middleware, which identifies a passkey sign-in as
`owner`, then the door's middleware. A restart ends the sign-ins in progress: start those again.
After a lost volume the door has no clients, passkeys or grants:
[sign in again](#sign-in-from-claude-code) and [connect nixie again](#connect-nixie).

Check the Pepys sink after a deploy. The server sends committed facts to the cluster ingest service
at `BOXXY_PEPYS_URL`. Set `PEPYS_BOXXY_TOKEN` from `boxxy-pepys-ingest` in `cloud-deploy`. Keep the
JSONL sink for local history. If the server reports a refused sink or batch, check the ingest
release and credentials before restarting the sender. See
[the event log](../architecture/data/event-ingest-and-queries.md#boxxy-facts).

The server follows pepys's workflow status through the `@zgeoff/boxxy-pepys-feed` plug-in. It reads
the `github_workflow_status` feed of pepys's private API at `BOXXY_PEPYS_API_URL`, the `pepys-host`
Service, and hands boxxy one `workflow-failing` event for each failing workflow of the repos in
`BOXXY_REPOS`. Keep `BOXXY_PEPYS_API_URL` apart from `BOXXY_PEPYS_URL`, which holds ingest. Both are
`disabled` when the stack has no pepys, and the install then leaves the plug-in out. The feed needs
pepys 0.6.2 or later. While pepys is out of reach the plug-in logs `pepys feed: can't reach pepys`
every 10 minutes, and it connects by itself when pepys is back. To check the feed after a release,
see [the pepys runbook](./pepys.md#roll-out-a-release). hq's deployment can declare a source on the
event to file work from it.

The server saves its live version in its store and loads it again at each start. The install also
keeps the input of the last passing `versions.put` in `/data/live-put.json`, and puts it again only
at a start whose store has no saved live version, such as the first start after an upgrade from a
server before 0.13.2. When that put fails, the install logs `boxxy server kept no live version`, and
the server serves with no live version until hq's next put.

The server refuses a version of hq's that names a repo the install lacks: the repos in stack config
`boxxy.repos`. boxxy also merges its own pull requests in those repos. This repo is public, so never
list a private repo there. The install runs no agent of hq's in the pod: every agent step of hq's
runs through the atc plug-in, outside the pod, on the atc daemon's agents. Only noslop's review
process runs a model in the pod, as [Reviews](#reviews) says. Ship a change to the repo list or a
plug-in package in this repo first.

The `@zgeoff/boxxy-atc` plug-in runs hq's `atc-session` worker and its `atc-message` reporter. The
worker refuses a session in a repo outside `boxxy.repos`, before it calls GitHub or atc. The server
reaches the atc gateway at `https://atc.geoff.cloud`, the address nixie uses, as the `boxxy` service
client, with the token in `BOXXY_ATC_TOKEN`. The client holds the read, spawn, message and kill
scopes, and the daemon's principal `service:boxxy` limits it to the `geoffcloud` target. The worker
spawns each agent session there as the daemon's `boxxy-read` agent, for triage, or its `boxxy-build`
agent. The pod's `BOXXY_ATC_SKILLS_ROOT` is `/var/lib/boxxy-skills`, a path on the daemon's host
that holds each pinned skills commit, as
[coding sessions](../architecture/compute/coding-sessions.md#skills-folders) explains.

Code in the pod can read the server's own variables, as
[identity and credentials](../architecture/network/identity-and-credentials.md#owner-and-service-access)
explains. noslop posts its review of each pull request as the noslop App. It reviews through the
Codex CLI or Claude Code. The sign-ins in this paragraph are the `noslop-review` process's, and
[Reviews](#reviews) covers a review in an imp. To see which, run `noslop config` in a checkout of
the repo it reviews and read the `adapter` line. Claude Code signs in with a copy of a Claude slot's
setup token, and Codex with [its own sign-in](#sign-codex-in).

The image builds on the Debian Bun base that `images/boxxy/versions.env` pins, with git, noslop, the
Codex CLI, Claude Code and bubblewrap added, and runs `bun /opt/boxxy/server.ts` as uid 65532 on a
read-only root. The pod writes to `/data` and to a disk-backed `/tmp`.

The `boxxy` namespace enforces the `privileged` Pod Security level, and the pod runs with an
`Unconfined` seccomp profile in its own user namespace (`hostUsers: false`), with the container's
`/proc` unmasked. bubblewrap needs the `Unconfined` profile and the unmasked `/proc`, and the pod
needs the rest to allow them. Kubernetes unmasks `/proc` only in a pod with its own user namespace.
The runtime's default seccomp profile refuses a user namespace to a process without `CAP_SYS_ADMIN`,
the `baseline` level refuses both an `Unconfined` profile and an unmasked `/proc`, and a masked
`/proc` stops bubblewrap from mounting the fresh `/proc` that Bun needs to start. The container
keeps its non-root user, read-only root, dropped capabilities and no privilege escalation.

To check that the pod can sandbox a process, run the two commands below in the pod, and expect both
to exit 0. When one fails, check first whether the pod's spec or the namespace's level has drifted
from the install.

```bash
bwrap --unshare-all --die-with-parent --ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/lib64 /lib64 --dev /dev --proc /proc /usr/local/bin/bun -e 'console.log(42)'
unshare -rn true
```

## Reviews

The server hosts two ways to run noslop's review of a pull request, and hq's flow picks one for each
review step:

- The `noslop-review` process runs noslop in the pod, with the model sign-ins that the pod holds.
- The `noslop-imp` worker runs noslop in an imp of its own, in impd's `reviews` project on
  geoffcloud-ovh. The imp boots the `agent` image with no egress, and impd's broker adds the
  `gh-read`, `codex-chatgpt` and `claude-setup-token` secrets to the requests each grant allows. The
  server then posts the result with the noslop App's keys.

The worker reaches impd at `BOXXY_IMPD_URL` with `BOXXY_IMPD_TOKEN`. Pulumi makes that token,
`boxxy-reviews`, while the stack deploys boxxy, so no vault item holds it. The token manages the
`reviews` project alone and can grant only those three secrets. Never put another imp in that
project, because the worker removes each imp there that belongs to no running review.

To list the review imps, whose names start with `rv-`:

```bash
bun run ops:host -- 'podman exec imp-host impz list --human' | grep -E 'NAME|rv-'
```

Expect one line for each review that is running. impd never expires an imp, so one left while the
server is down stays until the server starts. The worker removes such imps when it starts, and every
10 minutes after that.

When a review in an imp can't start, check these in order:

1. Run `bunx @boxxy/cli why <key>`, set up as [Call the server](#call-the-server) says. While impd
   is out of reach or out of room, boxxy tries the run again later, and shows it with `returned` as
   `not-now` and impd's reason in `returnedDetail`. Any other refusal fails the attempt.
2. Look for `noslop-imp:` lines in the pod's log, which name each imp the worker could not list or
   remove:

   ```bash
   bun run ops:host -- 'k3s kubectl -n boxxy logs boxxy-0 -c boxxy' | grep noslop-imp
   ```

3. Check that the pod reaches impd. Expect an HTTP status. An error points at the `boxxy-egress`
   network policy or at impd:

   ```bash
   bun run ops:host -- "k3s kubectl -n boxxy exec boxxy-0 -c boxxy -- bun -e 'console.log((await fetch(process.env.BOXXY_IMPD_URL)).status)'"
   ```

4. Check that impd holds the image and the secrets. Expect `agent` in the first list, and `gh-read`,
   `codex-chatgpt` and `claude-setup-token` in the second:

   ```bash
   bun run ops:host -- 'podman exec imp-host impz images list --human'
   bun run ops:host -- 'podman exec imp-host impz secrets list --human'
   ```

5. Check that the repo is in stack config `boxxy.repos`. The worker refuses any other repo. It also
   refuses a repo that `zgeoff` doesn't own, because it grants `gh-read` for the reviewed repo and
   the config repos together, and one grant covers one owner. `noslop-review` still takes that repo.

To replace the token, or to change its grants, change `token` in
[boxxy-names.ts](../../infra/shared/boxxy-names.ts) to a new name, because impd returns a token's
secret only when it creates the token. After the apply, remove the old token, which Pulumi retains,
with `bun run ops:host -- 'podman exec imp-host impz tokens remove <old-name>'`.

Pulumi also retains the token when the stack drops it, after you revert the change that declares it
or take boxxy out of the stack. Before you deploy boxxy again, remove it with
`bun run ops:host -- 'podman exec imp-host impz tokens remove boxxy-reviews'`, or the apply fails
because the name is taken.

## What holds what

| Item in the `cloud-deploy` vault | Holds                                                                                                                                                                                                                                                                                                                            | Read by                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `boxxy-owner-token`              | the owner's bearer token                                                                                                                                                                                                                                                                                                         | Pulumi, the owner's CLI                 |
| `boxxy-lead-agent-token`         | the lead agent's bearer token                                                                                                                                                                                                                                                                                                    | Pulumi, the lead agent                  |
| `boxxy-deploy-token`             | the deploy job's bearer token                                                                                                                                                                                                                                                                                                    | Pulumi, hq's `release` secret           |
| `boxxy-claude-token`             | a copy of the Claude setup token in `fleet/claude-setup-token-3`                                                                                                                                                                                                                                                                 | Pulumi                                  |
| `boxxy-github-app`               | the boxxy App's `app-id` and `private-key`                                                                                                                                                                                                                                                                                       | Pulumi                                  |
| `boxxy-atc-token`                | the token of the `boxxy` service client at the atc gateway                                                                                                                                                                                                                                                                       | Pulumi                                  |
| `boxxy-imp-door-token`           | the filler bearer of impd's `boxxy-imp-door` secret, which names no caller                                                                                                                                                                                                                                                       | Pulumi, impd                            |
| `zgeoff-agents-github-app`       | the `zgeoff-agents` App's `client_id`, `installation_id` and `private_key`; the server and the atc daemon's host mint their read-only GitHub tokens from all three, and impd's role secrets take only `client_id` and `private_key`, as [guest grants](../architecture/network/identity-and-credentials.md#guest-grants) explain | Pulumi, impd, the credentials installer |
| `noslop-github-app`              | the noslop App's `app-id`, `private-key` and `installation-id`                                                                                                                                                                                                                                                                   | Pulumi                                  |
| `boxxy-restic`                   | the restic repository's password                                                                                                                                                                                                                                                                                                 | Pulumi, the backup                      |
| `r2-boxxy-backup`                | the R2 key, endpoint and bucket of the restic repository                                                                                                                                                                                                                                                                         | Pulumi, the backup                      |

The server asks GitHub only for read permissions on its token, and mints a fresh one with 15 minutes
of the old one left. When GitHub mints no token at start, the server exits and names the App and its
installation. When a refresh fails, the server keeps the old token until it expires, and logs
`boxxy server kept its read token after a failed refresh`. The server also saves each token to
`git/read-token` in its data folder, readable only by the server's user. Its process worker, which
runs `noslop-review`, fetches private repos through a git credential helper that reads that file.
The `boxxy-read` agent's sessions get the `gh-read` secret instead, as
[Guest grants](../architecture/network/identity-and-credentials.md#guest-grants) says.

The prod apply job and your `cloud` profile read these items from the `cloud-deploy` vault. A `.env`
line whose item is missing fails every preview and apply, so create the items before the PR that
adds the lines merges.

`boxxy-claude-token` is a copy, because the apply reads only the `cloud-deploy` vault. When slot 3's
setup token changes, copy the new value into the item and [rotate](#rotate-a-token).

Mint each caller token as 32 random bytes in hex, and pipe it into its item, so the value never
reaches a command line:

```bash
item() { jq -Rs --arg title "$1" '{title: $title, category: "API_CREDENTIAL", fields: [{id: "credential", label: "credential", type: "CONCEALED", value: rtrimstr("\n")}]}'; }
openssl rand -hex 32 | item boxxy-deploy-token | op item create --vault cloud-deploy -
```

## Sign Codex in

The `noslop-review` process's reviews through Codex fail until Codex holds a ChatGPT sign-in on the
volume. Sign it in once after the first deploy, and again when the sign-in expires or a review fails
with a Codex auth error.

1. Start the device login in the server's pod:

   ```bash
   ssh -t root@geoffcloud-ovh k3s kubectl exec -it -n boxxy boxxy-0 -c boxxy -- env CODEX_HOME=/data/codex HOME=/data/home/noslop codex login --device-auth
   ```

   Expect a URL and a one-time code.

2. Open the URL on your device, sign in to ChatGPT, and enter the code. Expect Codex to print that
   it signed in.

The sign-in lives in `/data/codex/auth.json`, so it survives a restart and a new image.

## Call the server

From a tailnet device, call the server through the boxxy CLI, with its URL and a caller's token:

```bash
export BOXXY_URL=https://boxxy-api.geoff.cloud
export BOXXY_TOKEN="$(op read op://cloud-deploy/boxxy-owner-token/credential)"
bunx @boxxy/cli item list
```

Expect a JSON list of items. hq's deploy job runs `boxxy versions put` with the deploy token, from a
runner tagged `tag:boxxy-deploy`, against `http://boxxy-api.geoff.cloud:30090`, the server's
NodePort on the host's tailnet address, never through Traefik. That tag reaches no other port.

For an agent that acts for the owner, such as the owner's main session, set `BOXXY_URL` as the
example above does, and read `op://cloud-deploy/boxxy-lead-agent-token/credential` into
`BOXXY_TOKEN` in place of the owner token. Pass the token in the environment only, because any user
on the machine can read a process's arguments. The server names that caller `lead-agent`, and hq's
flows apply its `answer`, `designed` and `goAhead` messages, as
[who may steer an item](https://github.com/zgeoff/hq/blob/main/docs/architecture/flows.md#who-may-steer-an-item)
says. Give such an agent this token, never a door grant. hq's passkey middleware names a passkey
grant's caller `owner`, so the agent's messages would read as the owner's own. The token reaches
every procedure but `boxxy auth`, as
[owner and service access](../architecture/network/identity-and-credentials.md#owner-and-service-access)
says, so `boxxy item watch --awaiting`, `item send` and `item edit` all work with it.

## Sign in from Claude Code

Sign in once the image that serves the door runs, and again after the volume is lost. Expect a
server older than the CLI version in these steps to refuse the commands. Between the merge that sets
`boxxy.publicDoor` and the apply of the pull request that pins the new image,
`https://boxxy.geoff.cloud/mcp` answers 502. Run `boxxy auth` with the install's owner token only:
the server refuses a token the door issued with `door_token_refused`.

1. On a tailnet device, set the owner token and the server's tailnet address, then enroll a passkey:

   ```bash
   export BOXXY_URL=https://boxxy-api.geoff.cloud
   export BOXXY_TOKEN="$(op read op://cloud-deploy/boxxy-owner-token/credential)"
   bunx @boxxy/cli@0.15.0 auth passkey enroll
   ```

   Open the printed link, sign in to Cloudflare Access as the owner, and create a passkey.

2. Register Claude Code as a client, and copy the client ID the command prints:

   ```bash
   bunx @boxxy/cli@0.15.0 auth client add claude-code --redirect-uri http://localhost:33418/callback
   ```

3. In Claude Code's `boxxy` MCP server entry, set `url` to `https://boxxy.geoff.cloud/mcp`,
   `oauth.clientId` to the printed client ID and `oauth.callbackPort` to `33418`.

4. Run `/mcp` in Claude Code, pick `boxxy` and sign in with the passkey. Expect its tools to appear.

## Connect nixie

Connect nixie after you enroll a passkey, and again after the volume is lost.

1. Open
   [Servers in Nixie](https://github.com/zgeoff/nixie/blob/v0.185.1/docs/guides/tool-servers.md#connect-it).
   Select **Connect a server** if needed. Copy the return address from the form.
2. With the owner token and address from [Sign in from Claude Code](#sign-in-from-claude-code),
   register that exact return address.

   ```bash
   bunx @boxxy/cli@0.15.0 auth client add nixie --redirect-uri '<return_address>'
   ```

   Expect a client ID. For `client_name_taken`, use `bunx @boxxy/cli@0.15.0 auth client list`. Reuse
   the ID only if the registered return address matches the form. If it differs, leave the old
   registration intact. Repeat `auth client add` with a fresh client name in place of `nixie` and
   the exact return address from the form. Use the new client ID below.

3. In the Nixie form, enter `boxxy` under **Name**, `https://boxxy.geoff.cloud/mcp` under
   **Address**, the registered ID under **Client ID** and `read write offline_access` under
   **Scopes**. Select **Connect it** and use your passkey. Select **Sign in** and approve access on
   Boxxy. Expect **Signed in** and the list of tools.

## Upgrade the server

1. Bump each `@boxxy/*` package in `deploy/boxxy/package.json` that has a new release, keeping
   `@boxxy/server` and `@boxxy/auth-oauth` at the same version, because the server calls the door
   that `@boxxy/auth-oauth` builds. Bump any plug-in that hq's deployment names too. Run
   `bun install` in `deploy/boxxy/`, then run `bun run check:boxxy-install` and
   `bun run test:boxxy-image`. Expect both to pass.
2. Merge the change. The `store-images` job of the `Main` run publishes the new image, and the run
   opens a pull request that pins its digest. Merge that pull request: the `release` job of its run
   rolls `boxxy-0`. The server is down for the restart. Expect the `release` job to pass and
   `boxxy-0` to run the new image.

When a change also changes the variables the install reads, it deploys in two revisions. The merge's
own revision pairs the old image, which `infra/Pulumi.prod.yaml` still pins, with the new
`boxxy-env` Secret. The pin pull request's merge brings the image built from the change.

An old server names only the variables it lacks, so it ignores a variable it doesn't read, and
adding a variable is safe in that order. A renamed or removed variable leaves the old server without
a value, and it fails to start. The `release` job applies the merge at once, and the server stays
down until the pin's run applies the new image.

## Rotate a token

1. Put the new value in the item in `cloud-deploy`. For the deploy token, also set hq's `release`
   environment secret `BOXXY_DEPLOY_TOKEN` to it.
2. [Apply by hand](./prod-apply.md#apply-by-hand) from `main`. The `release` job of the `Main`
   workflow applies only a new commit, so it never runs for a change in 1Password alone. Expect the
   preview to replace the `boxxy-env` Secret and nothing else.
3. Wait for the new Secret to roll `boxxy-0`. The old token stops working once the new pod is ready.

## Session workspaces

Set no `credentialRef` on a boxxy spawn: geoffcloud-ovh's atc daemon configures no workspace
credential, and refuses a spawn that names one with `bad_args`. The daemon's host git carries a
read-only token of the `zgeoff-agents` GitHub App, which a timer on the host mints. The daemon first
asks the [git mirror](../architecture/compute/git-clone-sources.md) for a clone source. The mirror
holds only public repos, so for a private repo the daemon resolves the branch with its host git. The
imp then clones the repo. When that clone fails, the daemon clones the repo with its host git and
uploads the checkout. The agent's later GitHub requests go through its
[broker grant](../architecture/network/identity-and-credentials.md#guest-grants).

When an atc session on a private repo outside `boxxy.repos` fails with
`could not read Username for 'https://github.com'`, the host has no current token.
[Check the daemon's GitHub token](./atc-gateway.md#check-the-daemons-github-token).

## Back up now

```bash
ssh root@geoffcloud-ovh k3s kubectl -n boxxy create job --from=cronjob/boxxy-backup boxxy-backup-manual-$(date +%s)
ssh root@geoffcloud-ovh k3s kubectl -n boxxy logs -f job/<job-name>
```

Take `<job-name>` from the `job.batch/<job-name> created` line that the first command prints.

Expect the log to end with restic's retention table and `snapshot <id> saved` above it.

## Restore from a backup

`deploy/boxxy/restore-job.yaml` restores the store from a snapshot. It checks each database copy in
the snapshot, then replaces each database on the volume and removes their WAL files.

**CAUTION:** A restore replaces the store with the snapshot's. Every item, version and run the
server recorded after the snapshot is lost. Back up first if that state still matters.

1. Stop the server, so nothing writes during the restore:

   ```bash
   ssh root@geoffcloud-ovh k3s kubectl -n boxxy scale statefulset/boxxy --replicas=0
   ssh root@geoffcloud-ovh k3s kubectl -n boxxy wait --for=delete pod/boxxy-0 --timeout=120s
   ```

   Expect `pod/boxxy-0 condition met`.

2. Restore. To list the snapshots first, set `args: ["ls"]` in a copy of
   `deploy/boxxy/restore-job.yaml`, and create that copy. To restore a snapshot other than the
   latest, set the Job's `SNAPSHOT` variable to its ID. Take `<job-name>` from the line that
   `create` prints:

   ```bash
   ssh root@geoffcloud-ovh k3s kubectl create -f - < deploy/boxxy/restore-job.yaml
   ssh root@geoffcloud-ovh k3s kubectl -n boxxy logs -f job/<job-name>
   ```

   Expect restic's `Summary: Restored` line and no error.

3. Start the server, and check that it is up:

   ```bash
   ssh root@geoffcloud-ovh k3s kubectl -n boxxy scale statefulset/boxxy --replicas=1
   ssh root@geoffcloud-ovh k3s kubectl -n boxxy rollout status statefulset/boxxy --timeout=300s
   ```

   Expect the rollout to report complete, and a [call](#call-the-server) to `item list` to show the
   snapshot's items.
