# Operate stickybeak

stickybeak deploys a preview of a commit, a branch or a pull request, each in an imp of its own. It
runs as the `stickybeak` StatefulSet in k3s. The owner opens the API and the preview links at
`https://stickybeak.geoff.cloud` on the tailnet. Set the stack config `stickybeak` to deploy it. See
[traffic](../architecture/network/traffic.md) for its routes and
[identity and credentials](../architecture/network/identity-and-credentials.md) for its callers.

## Before the first deploy

The apply fails while an item is missing, so do these steps before you merge the stack config.

1. Create a GitHub App with **Contents** read access and **Pull requests** read and write access.
   Subscribe it to **Pull request** events, and set its webhook URL to
   `https://stickybeak-webhook.geoff.cloud/webhook`. Set the webhook's `content_type` to `json` with
   [GitHub's App webhook API](https://docs.github.com/en/rest/apps/webhooks#update-a-webhook-configuration-for-an-app),
   whose default is `form`. stickybeak answers HTTP `400` to a form body. Install the App on each
   repo that gets previews. Save its `client_id`, `private_key` and `webhook_secret` in the
   `stickybeak-github-app` item of the `cloud-deploy` vault.
2. Generate the two API tokens into their items:

   ```bash
   set -o pipefail
   item() { jq -Rse --arg title "$1" 'rtrimstr("\n") | select(length > 0) | {title: $title, category: "API_CREDENTIAL", fields: [{id: "credential", label: "credential", type: "CONCEALED", value: .}]}'; }
   openssl rand -hex 32 | item stickybeak-owner-token | op item create --vault cloud-deploy -
   openssl rand -hex 32 | item stickybeak-agent-token | op item create --vault cloud-deploy -
   ```

3. Make the impd token by hand, because it manages only the imps of the `previews` project, and the
   Pulumi `Token` resource can't name a project. Use the `item` function from step 2:

   ```bash
   bun run ops:host -- "podman exec imp-host impz tokens create stickybeak --grant 'manage:project=previews' --human" |
     item stickybeak-impd-token | op item create --vault cloud-deploy -
   ```

   Expect `impz tokens list` inside imp-host to show `stickybeak` with that one grant.

stickybeak deletes each imp in the `previews` project that it doesn't know, so never put another imp
in that project.

## What holds what

| Item in the `cloud-deploy` vault | Holds                                                    | Read by                 |
| -------------------------------- | -------------------------------------------------------- | ----------------------- |
| `stickybeak-github-app`          | the App's client ID, private key and webhook secret      | Pulumi                  |
| `stickybeak-impd-token`          | impd's token for the `previews` project                  | Pulumi                  |
| `stickybeak-owner-token`         | the owner's API token                                    | Pulumi, the owner's CLI |
| `stickybeak-agent-token`         | the agents' API token, which is also impd's secret value | Pulumi, impd            |

Pulumi puts only the SHA-256 of each API token in the server's config. You can call every procedure
with either API token.

## Give a repo previews

1. Install the GitHub App on the repo.
2. Add an entry with the repo's `name` to `stickybeak.repos` in `infra/Pulumi.prod.yaml` through a
   pull request. This repo is public, so never list a private repo.
3. Commit `preview/compose.yaml` to the repo. Follow stickybeak's
   [guide](https://github.com/zgeoff/stickybeak/blob/main/docs/guides/run-with-impz.md#deploy-one-preview).

## Give a repo's previews a secret

List the secret under `secrets` in the repo's `stickybeak.repos` entry, by a name from
[`stickybeak-machine-secrets.ts`](../../infra/shared/stickybeak-machine-secrets.ts). The impd secret
behind each name is in the same file. stickybeak can grant the secret only once its impd token lists
it, and Pulumi can't set that list on a token for one project. Run these steps after the apply has
made the secret. Run them again after a change to the secret's binding, which makes the token's
entry for it stale and removes each preview's grant of it.

1. Read what the token can grant now:

   ```bash
   bun run ops:host -- 'podman exec imp-host impz tokens list'
   ```

2. Set the list. The command replaces the whole list, so keep every name that step 1 showed for
   `stickybeak`, separated by commas:

   ```bash
   bun run ops:host -- 'podman exec imp-host impz tokens update stickybeak --grantable nixie-preview-model'
   ```

   Expect `impz tokens list` to show `nixie-preview-model` as grantable by `stickybeak`. Then open a
   preview of the repo to check the grant, because `/health` passes without the secret. Expect the
   preview to deploy.

3. After a change to the binding, redeploy each live preview of the repo, because opening one that
   is awake doesn't grant the secret again. Set up the CLI as in [Call the API](#call-the-api), then
   list the previews and redeploy each one:

   ```bash
   bunx @stickybeak/cli list --repo <owner>/<repo>
   bunx @stickybeak/cli redeploy <preview_id>
   bunx @stickybeak/cli wait <preview_id>
   ```

   Expect `"status":"ready"`.

Until the token lists the secret, a deploy that needs it fails with `FORBIDDEN: … may not grant`.
Open the preview link again after step 2.

## Check a deploy

1. Check the pod:

   ```bash
   bun run ops:host -- 'k3s kubectl -n stickybeak get pods'
   ```

   Expect `stickybeak-0` to be ready. The pod becomes ready once `/health` has listed the imps
   through impd, so impd accepted its token at that start. Kubernetes doesn't check `/health` again,
   so do step 3 to see whether the pod reaches impd now. When the pod isn't ready, read its log with
   `k3s kubectl -n stickybeak logs stickybeak-0`.

2. Check the machine image:

   ```bash
   bun run ops:host -- 'podman exec imp-host impz images list'
   ```

   Expect `stickybeak-machine`, pinned, at the digest in `stickybeak.machineImage`.

3. From a tailnet device, open `https://stickybeak.geoff.cloud/health`. Expect HTTP `200`.
4. Check the public route. Expect `401` for the unsigned delivery, and `404` for `/health`:

   ```bash
   curl -sS -o /dev/null -w '%{http_code}\n' -X POST https://stickybeak-webhook.geoff.cloud/webhook
   curl -sS -o /dev/null -w '%{http_code}\n' https://stickybeak-webhook.geoff.cloud/health
   ```

5. Push a commit to a pull request in a listed repo. Open **Advanced** in the GitHub App's settings
   and read the delivery of that push. Expect a `202` response. If you get a `400` that says
   `The body is not a delivery.`, the webhook sends `form`, so set its `content_type` to `json`.

## Call the API

From a tailnet device, name the server and the owner's token:

```bash
export STICKYBEAK_URL=https://stickybeak.geoff.cloud
export STICKYBEAK_TOKEN="$(op read op://cloud-deploy/stickybeak-owner-token/credential)"
bunx @stickybeak/cli create zgeoff/stickybeak --ref main
```

## Let an agent in an imp call the API

An agent session on geoffcloud-ovh or the home server gets the `stickybeak` auth profile, which sets
`STICKYBEAK_URL=https://stickybeak.imp.internal` and a placeholder `STICKYBEAK_TOKEN`. The session
holds no real token, because impd's broker adds the agents' token. Run `stickybeak list` to check
it. The agent can't open a preview's link, because an imp can't reach the tailnet.

Each server's atc daemon checks the profile's secret before it starts a session, so impd must hold
`stickybeak` and the daemon's token must list it as grantable. For the home server, follow
[Set up its atc daemon](./home-server.md#set-up-its-atc-daemon). On geoffcloud-ovh, the
[apply](./prod-apply.md) creates the secret and lists it on the `atc-cloud` token, so apply before
you switch the host to a build that adds the profile. A held switch skips the `release` job, so then
[apply by hand](./prod-apply.md#apply-by-hand) before you run the switch.

To let another imp on geoffcloud-ovh call the API:

1. Grant the secret to the imp by name:

   ```bash
   bun run ops:host -- 'podman exec imp-host impz grants add <imp> stickybeak'
   ```

   Expect `impz grants list <imp>` to list `stickybeak`.

2. In a session that starts after the grant, set `STICKYBEAK_URL=https://stickybeak.imp.internal`
   and leave `STICKYBEAK_TOKEN` unset. The CLI then sends no token, and impd's broker adds the
   agents' token.

## Rotate a token

An apply replaces the config Secret and restarts the pod, so the API is down for a moment.

- For an API token, put a fresh value in its item, then
  [apply by hand](./prod-apply.md#apply-by-hand). The apply changes the hash in the server's config,
  and for the agents' token impd's secret too. Imps keep their grants. Expect the old token to get
  HTTP `401`. For the agents' token, also replace the home server's copy, because Pulumi manages
  only geoffcloud-ovh's impd. Run the `stickybeak` command in
  [Set up its atc daemon](./home-server.md#set-up-its-atc-daemon) with `--replace`.
- For the impd token, stickybeak can't reach its imps from the removal until the apply ends. Remove
  the old token with `impz tokens remove stickybeak` inside imp-host, mint a new one as in
  [Before the first deploy](#before-the-first-deploy) but into the existing item, and apply by hand.
  The new token can grant no secret, so
  [give it each secret again](#give-a-repos-previews-a-secret).

## Restore impd's secret

When you restore an impd database from before stickybeak, impd lacks the `stickybeak` secret, and
`bun scripts/install-atc-gateway-credentials.ts` refuses to run without it. Add the secret with the
binding that Pulumi declares, so the next refreshed apply keeps its grants:

```bash
op read --no-newline op://cloud-deploy/stickybeak-agent-token/credential |
  bun run ops:host -- 'podman exec -i imp-host impz secrets add stickybeak \
    --kind static --hosts stickybeak.imp.internal --header authorization \
    --scheme bearer --upstream http://10.88.0.1:18087'
```

Expect `impz secrets list` inside imp-host to show `stickybeak` with that binding.

## After a lost volume

stickybeak has no backup. With an empty database, it deletes the imps it no longer knows. It deploys
an open pull request again when someone opens the preview link in its comment. Create every other
preview again.

## Take a release

The release check opens one pull request that moves the server, the machine image and the CLI in the
agent image to the same release. You don't merge it: every release merges on green checks, a major
one included. The apply imports the machine image into impd, then restarts the server. A running
preview keeps the image it booted from. Each server rebuilds its agent image after the merge, apart
from the apply, so a session runs the new CLI only when it starts on the rebuilt image. To check the
build on geoffcloud-ovh, follow [The host's build](./agent-image.md#the-hosts-build). Once the
`Main` run has applied the release, [check the deploy](#check-a-deploy).
