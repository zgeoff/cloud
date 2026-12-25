# Operate stickybeak

stickybeak deploys a preview of a commit, a branch or a pull request, each in an imp of its own. It
runs as the `stickybeak` StatefulSet in k3s. The owner opens the API and the preview links at
`https://stickybeak.geoff.cloud` on the tailnet. Set the stack config `stickybeak` to deploy it. See
[traffic](../architecture/network/traffic.md) for its routes and
[identity and credentials](../architecture/network/identity-and-credentials.md) for its callers. The
[preview service](./preview.md) on the host is a separate service with its own previews.

## Before the first deploy

The apply fails while an item is missing, so do these steps before you merge the stack config.

1. Create a GitHub App with **Contents** read access and **Pull requests** read and write access.
   Subscribe it to **Pull request** events, and set its webhook URL to
   `https://stickybeak-webhook.geoff.cloud/webhook`. Install it on each repo that gets previews.
   Save its `client_id`, `private_key` and `webhook_secret` in the `stickybeak-github-app` item of
   the `cloud-deploy` vault.
2. Generate the two API tokens into their items:

   ```bash
   set -o pipefail
   item() { jq -Rse --arg title "$1" 'rtrimstr("\n") | select(length > 0) | {title: $title, category: "API_CREDENTIAL", fields: [{id: "credential", label: "credential", type: "CONCEALED", value: .}]}'; }
   openssl rand -hex 32 | item stickybeak-owner-token | op item create --vault cloud-deploy -
   openssl rand -hex 32 | item stickybeak-agent-token | op item create --vault cloud-deploy -
   ```

3. Make the impd token by hand. It manages the imps of the `previews` project and nothing else, and
   the Pulumi `Token` resource can't name a project. Use the `item` function from step 2:

   ```bash
   ssh root@geoffcloud-ovh "podman exec imp-host impz tokens create stickybeak --grant 'manage:project=previews' --human" |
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

Pulumi puts only the SHA-256 of each API token in the server's config. Each API token can call every
procedure.

## Give a repo previews

1. Install the GitHub App on the repo.
2. Add the repo to `stickybeak.repos` in `infra/Pulumi.prod.yaml` through a pull request. This repo
   is public, so never list a private repo.
3. Commit `preview/compose.yaml` to the repo, as stickybeak's
   [guide](https://github.com/zgeoff/stickybeak/blob/main/docs/guides/run-with-impz.md#deploy-one-preview)
   shows.

## Check a deploy

1. Check the pod:

   ```bash
   bun run ops:host -- 'k3s kubectl -n stickybeak get pods'
   ```

   Expect `stickybeak-0` to be ready. The readiness check lists the imps through impd, so a ready
   pod can reach impd with a token that impd accepts. When the pod isn't ready, read its log with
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

## Call the API

From a tailnet device, name the server and the owner's token:

```bash
export STICKYBEAK_URL=https://stickybeak.geoff.cloud
export STICKYBEAK_TOKEN="$(op read op://cloud-deploy/stickybeak-owner-token/credential)"
bunx @stickybeak/cli create zgeoff/stickybeak --ref main
```

## Let an agent in an imp call the API

An agent in an imp on geoffcloud-ovh calls `https://stickybeak.imp.internal` and holds no token.
impd's broker adds the agents' token. An imp can't reach the tailnet, so the agent can call the API
but can't open a preview's link.

1. Grant the secret to the imp. No atc auth profile selects it, so grant it to each imp by name:

   ```bash
   bun run ops:host -- 'podman exec imp-host impz grants add <imp> stickybeak'
   ```

   Expect `impz grants list <imp>` to list `stickybeak`.

2. In a session that starts after the grant, set `STICKYBEAK_URL=https://stickybeak.imp.internal`
   and leave `STICKYBEAK_TOKEN` unset.

## Rotate a token

An apply replaces the config Secret and restarts the pod, so the API is down for a moment.

- For an API token, put a fresh value in its item, then
  [apply by hand](./prod-apply.md#apply-by-hand). The apply changes the hash in the server's config,
  and for the agents' token impd's secret too. Imps keep their grants. Expect the old token to get
  HTTP `401`.
- For the impd token, stickybeak can't reach its imps from the removal until the apply ends. Remove
  the old token with `impz tokens remove stickybeak` inside imp-host, mint a new one as in
  [Before the first deploy](#before-the-first-deploy) but into the existing item, and apply by hand.

## After a lost volume

stickybeak has no backup. With an empty database, it deletes the imps it no longer knows. It deploys
an open pull request again when someone opens the preview link in its comment. Create every other
preview again.

## Take a release

The release check opens one pull request that moves the server and the machine image to the same
release. Patch and minor releases merge on green checks. The apply imports the machine image into
impd, then restarts the server. A running preview keeps the image it booted from.
