# nixie

Use this runbook to deploy, upgrade, check and restore nixie, and to manage its secrets, impd token
and sandbox images. Any operator of geoff.cloud uses it.

nixie runs in k3s from the stack config `nixie` and the files in `deploy/nixie/`, and answers at
`https://nixie.geoff.cloud` on the tailnet. See how clients reach Nixie over the [tailnet](../architecture/network/traffic.md#tailnet-ingress-and-host-ports). Run the Pulumi steps from a clean checkout of `main`, as
[change infrastructure](./workflows.md#change-infrastructure) describes.

**CAUTION:** The secrets file holds the deployment key, which wraps every key in nixie's key store.
A leaked age key decrypts every earlier commit of the file, so after a leak, rotate every secret the
file ever held. Never print a decrypted value, and never put one on a command line.

## What holds what

| Where                                                     | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| vault `cloud`, item `nixie-age-host`                      | the age identity that the pod holds; its public half is in `deploy/nixie/.sops.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| vault `cloud`, item `nixie-age-recovery`                  | the age identity that stays off the host; restores need only it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| vault `cloud`, item `nixie-deployment-key`                | the deployment key, 32 random bytes in base64                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| vault `cloud`, item `nixie-model-credential`              | the Claude setup token behind every profile on `api.anthropic.com`; impd's model secrets hold copies of it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| vault `cloud`, item `nixie-openrouter-credential`         | the OpenRouter key behind every profile on `openrouter.ai`; impd's model secrets hold copies of it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| vault `cloud`, item `nixie-definitions-deploy-key`        | git-sync's read-only deploy key for `zgeoff/nixie-definitions`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| vault `nixie`, item `nixie-definitions-export-token`      | the token nixie opens skill pull requests in `zgeoff/nixie-definitions` with                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| vault `nixie`, item `nixie-prod-read-token`               | the API token that nixie answers only read procedures for; `config.yaml` lists its SHA-256                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| vault `nixie`, item `nixie-prod-kubeconfig`               | a kubeconfig for the `nixie-verify` account, whose token lasts 90 days                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| vault `cloud`, item `nixie-restic`                        | the restic password of nixie's backup data repository                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| vault `cloud`, item `nixie-key-restic`                    | the restic password of nixie's backup key repository                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| vault `cloud`, item `r2-nixie-backup`                     | the R2 key, endpoint and bucket of both of nixie's backup repositories                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| vaults `cloud` and `cloud-deploy`, item `nixie-atc-token` | nixie's service token at the atc gateway, also in the secrets file as `atc_token` under `connector_credentials`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| vault `cloud`, item `nixie-vapid`                         | the VAPID key pair of nixie's web push notices, in the fields `public_key` and `private_key`; `config.yaml` holds the public key, and the secrets file holds the private key. Keep the pair: a new one ends every browser's subscription                                                                                                                                                                                                                                                                                                                                                                                                       |
| `deploy/nixie/secrets.sops.yaml`                          | the deployment key, nixie's impd token and the definitions export App's private key. Under `settings`: the owner's settings; `gateway-control`, from vault `cloud`, item `model-gateway-control`; and `vapid_private_key`, from item `nixie-vapid`. Under `connector_credentials`, each from vault `nixie` unless named: `kagi`, from item `kagi`; `openai-images` and `speech`, both from item `voice-openai`; `twilio`, from item `twilio`, field `api-key-secret`; `atc_token`, from vault `cloud`, item `nixie-atc-token`; `fastmail`, from item `fastmail-jmap`; and `gemini-images` and `gemini-listen`, both from item `gemini-api-key` |
| impd                                                      | the token `nixie`, one model secret per profile, sent to the model gateway, and nixie's sandbox images                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

## Set up the helpers

Run these in the repo root first. Each sops step below uses the sops in the nixie image of the
release to deploy, because nixie decrypts with that sops:

```bash
NIXIE_IMAGE='ghcr.io/zgeoff/nixie:<version>@sha256:<nixie_digest>' # the release to deploy
sops_nixie() {
  SOPS_AGE_KEY="$(op read op://cloud/nixie-age-recovery/credential)" docker run --rm -i \
    --user "$(id -u):$(id -g)" -e HOME=/tmp -e SOPS_AGE_KEY -v "$PWD/deploy/nixie:/w" -w /w --entrypoint /usr/local/bin/sops \
    "$NIXIE_IMAGE" "$@"
}
host_imp() { ssh root@geoffcloud podman exec -i imp-host impz "$@"; }
```

`host_imp` sends its standard input over SSH, so a secret piped into it never reaches the host's
journal.

## Add nixie's model secrets to impd

nixie reaches its models through impd's broker, which adds the model credential to each request a
sandbox sends to a profile's model host, `api.anthropic.com`, `openrouter.ai` or `chatgpt.com`, and
sends the request to the [model gateway](./model-gateway.md) in place of that host. Each host has
its own item in vault `cloud`. impd keeps one model secret for each profile that `config.yaml`
lists, under the name that
[nixie's names in impd](https://github.com/zgeoff/nixie/blob/main/docs/architecture/deployment/impd-names.md#model-secrets)
defines. nixie derives the name from the profile, the header and the host, never from the
credential, so the name stays the same when the credential changes. nixie's token cannot add a
secret, so `host_imp` adds each one as impd's root user inside imp-host.

Before the first deploy, and after a profile joins `config.yaml`, add the model secrets:

1. Set each secret's name, host and credential item, one secret per line in `model_secrets`; the
   names, one per line in `secret_names` for the loops; and the names comma-separated in `secrets`
   for [nixie's token](#mint-nixies-impd-token):

   ```bash
   model_secrets=$(bun -e 'const c = Bun.YAML.parse(await Bun.file("deploy/nixie/config.yaml").text()); for (const [id, p] of Object.entries(c.models.profiles)) console.log(id, p.auth_header ?? "bearer", new URL(p.base_url).hostname)' \
     | while read -r profile header host; do
         case "$host" in
           api.anthropic.com) item=nixie-model-credential ;;
           openrouter.ai) item=nixie-openrouter-credential ;;
           chatgpt.com) item=model-gateway-gpt-6-luna-route-key ;;
           *) echo "no credential item for $host" >&2; continue ;;
         esac
         printf '%s\n%s\n%s' "$profile" "$header" "$host" | sha256sum | cut -c1-19 \
           | sed "s/^/nixie-model-/; s/\$/ $host $item/"
       done)
   secret_names=$(printf '%s\n' "$model_secrets" | cut -d' ' -f1)
   secrets=$(printf '%s\n' "$secret_names" | paste -sd, -)
   ```

   Expect no `no credential item` line. For a profile on another host, add its own item, and a case
   for it here. A Codex profile has no `auth_header`, because the broker always sends its secret as
   a bearer header. The `chatgpt.com` item holds the route key of the model gateway's
   [plan route](./model-gateway.md#add-the-chatgpt-plan-route), not a model credential.

2. Add each secret that impd lacks:

   ```bash
   printf '%s\n' "$model_secrets" | while read -r secret host item; do
     op read "op://cloud/$item/credential" | tr -d '\n' | host_imp secret add "$secret" \
       --kind static --hosts "$host" --header authorization --scheme bearer \
       --upstream http://10.88.0.1:8789
   done
   ```

   Expect a table row for each new name. For each name impd already holds, expect
   `impz: CONFLICT: secret <name> already exists`, and the loop goes on to the next name.

3. List the secrets:

   ```bash
   host_imp secret ls < /dev/null | grep '^nixie-model-'
   ```

   Expect each name with its host, `api.anthropic.com`, `openrouter.ai` or `chatgpt.com`, then
   `-> http://10.88.0.1:8789`. When a profile lacks its secret, nixie cannot create the sandbox that
   uses the profile, and the `imp_host` part of nixie's `/health/ready` reports unready.

## Rotate the model credential

nixie's secrets file holds no model credential, so to rotate one, replace each model secret's value
in impd under the same name. The names, nixie's token and every grant stay as they are, and the
rotation needs no PR, no deploy and no restart. The steps below rotate the Claude setup token. To
rotate the OpenRouter key, run them with the item `nixie-openrouter-credential` and the host
`openrouter.ai` in place of `nixie-model-credential` and `api.anthropic.com`.

**CAUTION:** A wrong value fails every model call of production nixie until the next replace.
Compare digests before the replace. Never send a test turn to production nixie, because the turn
writes into its real memory.

1. Put the new setup token in vault `cloud`, item `nixie-model-credential`, field `credential`.

2. Print the first 8 hex of the item's SHA-256:

   ```bash
   op read op://cloud/nixie-model-credential/credential | tr -d '\n' | sha256sum | cut -c1-8
   ```

   Expect the digest that the same pipeline prints for the item you copied the new token from.

3. Record the model secrets, and in the `IMPS` column the imps each one is granted to:

   ```bash
   host_imp secret ls < /dev/null | grep '^nixie-model-'
   ```

4. Set the names with step 1 of
   [Add nixie's model secrets to impd](#add-nixies-model-secrets-to-impd).

5. Replace the value of each secret on `api.anthropic.com`. The kind, the host, the header and the
   upstream stay the same, so each grant stays valid:

   ```bash
   printf '%s\n' "$model_secrets" | awk '$2 == "api.anthropic.com" { print $1 }' | while IFS= read -r secret; do
     op read op://cloud/nixie-model-credential/credential | tr -d '\n' | host_imp secret add "$secret" \
       --kind static --hosts api.anthropic.com --header authorization --scheme bearer \
       --upstream http://10.88.0.1:8789 --replace
   done
   ```

6. Run the listing from step 3 again.

   Expect the same names, with the same imps.

7. Wait for production nixie's next model call. Each conversation turn and each memory write makes
   one, so the wait lasts until the owner next talks to nixie.

8. Read the requests that impd's broker sent with a model secret:

   ```bash
   host_imp audit --limit 1000 < /dev/null | grep ' nixie-model-'
   ```

   Expect a `200` from `api.anthropic.com` timestamped after the replace. A `401` means the new
   token is wrong. Put the right token in 1Password, and run steps 2 to 8 again.

The preview service's secret `preview-model-counted` holds the same credential, and the Pulumi
program writes it ([guest grants](../architecture/network/identity-and-credentials.md#guest-grants)).
Update the item's copy in `cloud-deploy` too, then [apply by hand](./workflows.md#apply-by-hand)
from `main`, or the previews keep the old token.

## Pin nixie's sandbox images

nixie adds its sandbox images to impd with its own token, which cannot pin an image. Pin them with
`host_imp`, which runs `impz` as root inside imp-host, so that impd's image eviction never removes
one and a new sandbox never waits for a pull. Before nixie creates a sandbox on an evicted image,
nixie adds the image again, so an image that misses its pin costs only a pull.

Run this section after you deploy a nixie bump PR that has the label `sandbox-images-changed`
([Release check](./release-check.md)), once step 3 of [Deploy or upgrade](#deploy-or-upgrade) shows
every part ready. For a dry run, which changes nothing in impd, run steps 1 and 3 only.

1. From the `main` that holds the bump, print the nixie image that the bump replaced:

   ```bash
   git log --format= -p -- infra/Pulumi.prod.yaml | grep '^-.*ghcr.io/zgeoff/nixie:' | head -1
   ```

   Expect 1 line, `-    image: <ref>`. Set `PREVIOUS_IMAGE` to its `<ref>`:

   ```bash
   PREVIOUS_IMAGE='ghcr.io/zgeoff/nixie:<version>@sha256:<nixie_digest>'
   ```

2. Pin each sandbox image of `NIXIE_IMAGE` by the name nixie gives it:

   ```bash
   docker run --rm --entrypoint nixie "$NIXIE_IMAGE" sandbox-manifest | jq -r '.[].name' \
     | while read -r name; do host_imp image pin "$name" < /dev/null; done
   ```

   Expect `host_imp image ls < /dev/null` to show `yes` in the `PINNED` column of each name in the
   manifest.

3. List the sandbox images to unpin. Every image that nixie adds has a name that starts with
   `nixie-`, so the list starts from each pinned image under that prefix. An image keeps its pin
   when one of these holds:
   - the manifest of `NIXIE_IMAGE` or `PREVIOUS_IMAGE` lists its name. An unchanged image has the
     same name in both manifests.
   - an imp runs on it, asleep or awake, so `host_imp ls < /dev/null` shows its name in the `IMAGE`
     column. An imp stays on the image it started from after nixie moves to a new release.

   An image kept for an imp stays pinned until the next run of this section after the imp ends.

   ```bash
   manifest() { docker run --rm --entrypoint nixie "$1" sandbox-manifest | jq -r '.[].name'; }
   unpin="$(
     set -o pipefail
     pinned="$(host_imp image ls --json < /dev/null \
       | jq -r '.[] | select(.pinned and (.name | startswith("nixie-"))) | .name')" || exit 1
     current="$(manifest "$NIXIE_IMAGE")" || exit 1
     previous="$(manifest "$PREVIOUS_IMAGE")" || exit 1
     in_use="$(host_imp ls --json < /dev/null | jq -r '.[].image')" || exit 1
     comm -23 <(sort -u <<< "$pinned") <(printf '%s\n' "$current" "$previous" "$in_use" | sort -u)
   )" && sed 's/^/unpin: /' <<< "${unpin:-none}" || { unpin=''; echo 'a listing failed: unpin nothing' >&2; }
   ```

   Expect one `unpin: <name>` line per image, or `unpin: none`. When the image listing, a manifest
   or the imp listing fails, the command prints `a listing failed: unpin nothing` and empties the
   list. Fix the failure and run step 3 again.

4. Unpin each name on the list:

   ```bash
   while read -r name; do
     [ -z "$name" ] || host_imp image unpin "$name" < /dev/null
   done <<< "$unpin"
   ```

   Expect `host_imp image ls < /dev/null` to show `no` in the `PINNED` column of each name on the
   list.

## Mint nixie's impd token

With this token, nixie manages only its own imps, grants only the model secrets, and adds only
images from refs under `ghcr.io/zgeoff/nixie-`, under names that start with `nixie-`. The image ref
prefix lets nixie add its own sandbox images at start.

1. Set `secrets` with step 1 of
   [Add nixie's model secrets to impd](#add-nixies-model-secrets-to-impd).

2. Mint the token straight into the secrets file, so its value never prints:

   ```bash
   host_imp token new nixie --scope manage --imps 'nixie-*' --grantable "$secrets" \
     --image-ref-prefix ghcr.io/zgeoff/nixie- < /dev/null \
     | tr -d '\n' | jq -Rs . | sops_nixie set --value-stdin secrets.sops.yaml '["impd_token"]'
   ```

   Expect the command to exit 0 and print nothing.

3. If the sops step fails, remove the token with `host_imp token rm nixie < /dev/null`, then run
   step 2 again. impd prints a token's value only once, at the mint, so a failed write loses it.

The mint sets the token's first grantable list. After that, the Pulumi program owns the list and the
image ref prefix ([guest grants](../architecture/network/identity-and-credentials.md#guest-grants)). The
list is the names in `infra/impd/build-impd-token-specs.ts`, kept by hand. After a profile joins
`config.yaml`, add its secret first, as
[Add nixie's model secrets to impd](#add-nixies-model-secrets-to-impd) describes, then add its name
to that list. The apply of the change points the token at the new list. A name taken off the list
loses its grants on nixie's imps. Never change the list with `impz token set`: the next apply sets
it back.

## Change a secret

A change to the secrets file reaches nixie through a PR and an apply. In the commands below,
`<vault>`, `<item>` and `<field>` name the value in 1Password, and `<key>` names its key in the
secrets file.

1. Set the value from 1Password on stdin:

   ```bash
   op read op://<vault>/<item>/<field> | tr -d '\n' | jq -Rs . \
     | sops_nixie set --value-stdin secrets.sops.yaml '["<key>"]'
   ```

2. Decrypt the file with the recovery age identity, printing only its keys:

   ```bash
   sops_nixie decrypt --output-type json secrets.sops.yaml | jq -c 'keys'
   ```

   Expect
   `["connector_credentials","definitions_export_app_key","deployment_key","impd_token","settings"]`.

3. Commit the file through a PR. Once CI passes on `main`, the `release` job of the `Main` workflow
   applies it ([prod apply](./prod-apply.md)).

When the pod's age identity changes, put its public half in `deploy/nixie/.sops.yaml`, then run
`sops_nixie updatekeys -y secrets.sops.yaml`.

## Deploy or upgrade

1. For the first deploy, once the secrets file holds `impd_token` and
   `connector_credentials.atc_token`, add the stack config `nixie` in one PR. nixie refuses to start
   while `config.yaml` sets `coding.atc` and `connector_credentials` has no `atc_token`. Setting it
   approves the deploy, and the program creates nothing for nixie without it:

   ```yaml
   geoff-cloud:nixie:
     image: ghcr.io/zgeoff/nixie:<version>@sha256:<nixie_digest>
     webImage: ghcr.io/zgeoff/nixie-web:<version>@sha256:<web_digest>
     hostname: nixie.geoff.cloud
   ```

   For an upgrade, set `image`, `webImage` and `backupImage` in the stack config `nixie` to the new
   release's tags and digests, from its release notes, in one PR. In the same PR, run
   `bun run write:restore-job`, set `@heynixie/contract` in `package.json` and
   `@heynixie/pulumi-k8s` in `infra/package.json` to the same version, and run `bun install`. The
   type check then fails when the release dropped or renamed a procedure that the deploy checks
   call, or an export of the kit that the Pulumi program uses. Anything the release added needs no
   change. The release check's nixie bump makes all these changes
   ([Release check](./release-check.md)).

   When the release changes `apps/model-gateway` in nixie, also pin the gateway in
   `nixos/packages/model-gateway.nix` to the same release, in the same PR. Before you merge it, copy
   the gateway's store, as [roll the gateway back](./model-gateway.md#roll-the-gateway-back)
   describes. Once the PR merges, the `release` job of the `Main` workflow applies the new image
   with no step 2 by hand, so switch the host with `bun run ops:switch-host` as soon as that run
   ends. Until the switch, nixie refuses the older gateway's status and stays paused with the cause
   `spending`, and the switch clears the pause. When the PR also changes `deploy/nixie/config.yaml`,
   the guard holds the run ([prod apply](./prod-apply.md#answer-a-held-run)). Switch the host first,
   then apply the held plan, so nixie never runs against the older gateway.

2. Wait for the `Main` run that the merge starts, and read it as [prod apply](./prod-apply.md)
   describes. To apply by hand instead, follow [apply by hand](./workflows.md#apply-by-hand).
   Preview and apply with these commands:

   ```bash
   bun run ops:preview -- --refresh
   bun run ops:up
   ```

   For a new nixie image, the apply first runs the Job that adds the release's sandbox images to
   impd
   ([sandbox images before a roll](../architecture/deployment/guest-images.md#nixie-sandbox-images)),
   so the machine that applies needs `kubectl` and `bun`. Expect
   `run-sandbox-image-job: job.batch/<job_name> added nixie's sandbox images` in the output of
   `command:local:Command nixie-sandbox-images` before the StatefulSet updates.

3. Check readiness from the host:

   ```bash
   ssh root@geoffcloud k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health
   ```

   Expect every part ready and exit 0. The log line `writer.started` in
   `k3s kubectl -n nixie logs nixie-0 -c nixie` shows the database opened, with its schema version.

4. Check the route from a tailnet device: `curl -sS https://nixie.geoff.cloud/health/live`. Expect
   HTTP 200.

5. Run the deploy checks, as [Check a deploy](#check-a-deploy) describes.

6. For a release that changes its sandbox images, pin them, as
   [Pin nixie's sandbox images](#pin-nixies-sandbox-images) describes.

## Replace nixie's StatefulSet

Kubernetes refuses an in-place change to some StatefulSet fields, such as the pod management policy
and the claim template. To change one, Pulumi replaces the StatefulSet `nixie`, which the
`@heynixie/pulumi-k8s` component registers. It deletes the old StatefulSet, waits until `nixie-0` is
gone, and then creates the new one. The delete keeps the claim `data-nixie-0`, because a StatefulSet
keeps its claims by default, and the new `nixie-0` mounts the same claim. The claim is not a Pulumi
resource, so the plan never touches it. nixie is down from the delete until the new pod turns ready,
so run the replace in a host window.

**CAUTION:** The replace stops nixie and depends on the claim to keep its data. Back up first, and
record the claim before you start, so that you can show the same volume came back.

1. Read the held plan, as [Answer a held run](./prod-apply.md#answer-a-held-run) describes. Expect
   one replace, `+-` on the StatefulSet `nixie` (`kubernetes:apps/v1:StatefulSet::nixie`, under the
   `heynixie:k8s:Nixie` component in the URN), and no delete.
2. Back up now, as [nixie's backup](./nixie-backup.md#back-up-now) describes.
3. Record the claim, its volume and the data:

   ```bash
   ssh root@geoffcloud k3s kubectl -n nixie get pvc data-nixie-0 \
     -o custom-columns=UID:.metadata.uid,VOLUME:.spec.volumeName,CLASS:.spec.storageClassName
   ssh root@geoffcloud k3s kubectl get pv \
     -o custom-columns=NAME:.metadata.name,RECLAIM:.spec.persistentVolumeReclaimPolicy,CLAIM:.spec.claimRef.name
   ssh root@geoffcloud k3s kubectl -n nixie exec nixie-0 -c nixie -- ls -l /data
   ```

   Expect the class `local-path-retain`, the reclaim policy `Retain` on the volume of
   `data-nixie-0`, and `nixie.db` and `keys.db` in the list.

4. Apply the held plan, as step 2 of [Answer a held run](./prod-apply.md#answer-a-held-run)
   describes, and watch it finish.
5. Run the three commands of step 3 again. Expect the same claim UID and volume, and `nixie.db` and
   `keys.db` at least as large as before.
6. Check readiness and run the deploy checks, as steps 3 to 5 of
   [Deploy or upgrade](#deploy-or-upgrade) describe. The log line `writer.started` shows the same
   schema version as before the replace.

If the run fails after the delete, the claim and its volume stay, and nixie has no pod. Fix the
cause and apply again. The new StatefulSet mounts the same claim.

## Check a deploy

The `release` job of the `Main` workflow runs nixie's API check and nixie's own prod doctor after
each apply. Read their failures with [the prod apply runbook](./prod-apply.md). Two more checks
prove a deploy end to end. Run both after each deploy or upgrade of nixie, from a repo checkout on a
tailnet device that reaches `root@geoffcloud` over SSH. Neither writes to nixie's conversation. The
stream check revokes the device session it enrols, and the sandbox check removes the imp it creates.
CI never runs them, because they need the live host.

**CAUTION:** A check that stops early can leave its session or its imp behind. The stream check
prints the ID of a session it could not revoke: revoke it from nixie's device list. The sandbox
check prints the name of an imp it could not remove: remove it with
`host_imp rm <name> < /dev/null`.

1. Check the live stream through the ingress:

   ```bash
   bun run nixie:check-stream
   ```

   The check enrols a device session with a code from nixie's pod, counts the conversation's
   records, holds a live stream on the conversation open for 30 s, counts the records again, reads
   whether nixie is paused, and revokes the session. It sends no message. Expect a `stream held`
   line with `opened`, at least 5 events and a `longest wait` of 15 s or less, then the line
   `nixie is running`, and last the line `stream check passed`. The check counts every event on the
   stream, keepalives and records alike, because nixie sends a keepalive only while the stream is
   idle. When nixie is paused, the check fails with `nixie is paused, cause <cause>, since <time>`.
   The cause `spending` clears when the model gateway reports spend under its limits. When the pause
   follows a new gateway release, switch the host, as [Deploy or upgrade](#deploy-or-upgrade)
   describes. To see what the conversation did during the hold, read the `records` and `changes`
   counts on the `stream held` line, and the `conversation records before` and
   `conversation records after` lines. Any numbers pass, so you can run the check while someone uses
   nixie.

2. Check the fetch sandbox's egress:

   ```bash
   bun run nixie:check-sandbox 100.69.47.33:443
   ```

   The check creates one imp, `fetch-check-<8 hex>`, from nixie's fetch image under imp's `public`
   policy, as nixie's web fetch tool does. The imp must read `https://example.com/`, and must not
   connect to impd, the node's addresses, nixie's pod and Service, or a tailnet address. The check
   removes the imp at the end. Expect `public page: https://example.com/ answered 200 true`, every
   `from the sandbox` line `blocked`, and the last line `fetch sandbox check passed`.

   Each target must first connect from the host, because an address with no listener refuses the
   sandbox whatever the firewall does. Pass the tailnet target as the argument, because the check
   has no default: `100.69.47.33:443` is nixie's ingress. To probe another tailnet address, pass it
   with a port that listens: `bun run nixie:check-sandbox <tailnet address>:<port>`.

   The tailnet target must not use port 53, and the check refuses one. imp redirects a public
   sandbox's DNS connections to its own DNS proxy, so a probe of port 53 connects even from a
   correctly isolated sandbox and fails the check. The check also refuses an address outside the
   tailnet's ranges, `100.64.0.0/10` and `fd7a:115c:a1e0::/48`. An address such as loopback reaches
   a different listener from the host than from the sandbox, so the probe would prove nothing.

## Enrol a device

nixie signs a device in with a one-time code:

```bash
ssh root@geoffcloud k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie enrol-code
```

Open `https://nixie.geoff.cloud` on the device and enter the code before it expires.

## Reset nixie's data

The reset empties nixie so that a test starts again with no history. It runs nixie's own
`nixie reset --keep-sessions --yes`
([nixie's host commands](https://github.com/zgeoff/nixie/blob/main/docs/architecture/deployment/host-commands.md#the-reset)),
which destroys every sandbox, removes every record and memory, and keeps every signed-in device
signed in. nixie then exits and the kubelet starts it again.

**CAUTION:** Only a restore from a backup undoes a reset. Run a backup first, as
[nixie's backup](./nixie-backup.md#back-up-now) describes, if any of the data matters.

1. List what the reset keeps. The dry run asks nixie for its device sessions and changes nothing:

   ```bash
   bun run nixie:reset --dry-run
   ```

2. Run the reset:

   ```bash
   bun run nixie:reset --confirm
   ```

   Expect nixie's answer,
   `nixie removed the log up to sequence <n> at <time> and kept <k> device sessions signed in.`,
   then a last line that starts with `reset done`.

3. Check that nixie started again: `bash scripts/check-nixie-ready.sh root@geoffcloud`. Expect
   `== nixie ready:` and every part.

Without a flag the script refuses and reaches nothing. A failed reset prints nixie's answer, and
nixie's log holds the reason. Fix the cause and run the reset again: a second reset finishes the
work of one that stopped part way.

## Keep nixie's data out of copies

A forget in nixie removes an item everywhere nixie holds it, but a copy taken outside nixie keeps
it. An Onidel snapshot of the root disk holds no copy, because nixie's volume sits on the encrypted
zvol on `vdb` ([protection at rest](../architecture/data/host-storage.md#k3s-storage)).

### imp backups

nixie creates each sandbox with imp's backup opt-out, so no backup holds a nixie sandbox. A sandbox
made before the opt-out stays backed up until nixie replaces it at its next start. Check the
repository with a helper that runs restic in imp-host with impd's own settings:

```bash
host_restic() {
  ssh root@geoffcloud "podman exec imp-host sh -c 'export RESTIC_REPOSITORY=\$IMP_BACKUP_REPOSITORY RESTIC_PASSWORD_FILE=\$IMP_BACKUP_PASSWORD_FILE; restic $*'" < /dev/null
}
host_restic snapshots --no-lock --json \
  | jq -r '.[] | select(any(.tags[]; startswith("imp=nixie-"))) | .short_id'
host_restic dump --no-lock latest /var/lib/imp/backup/tree/manifest.json \
  | jq -c '[.imps[].name | select(startswith("nixie-"))]'
```

Expect no snapshot ID and `[]`. An `excluded=nixie-<id>` tag is expected, because impd tags each
sandbox that a backup leaves out. If a snapshot holds a nixie sandbox, first check that
`host_imp ls --json` shows `"backup": false` on every `nixie-*` imp, or the next backup brings the
copy back.

**CAUTION:** A forget cannot be undone. It also removes every other imp's copy in that snapshot, so
forget only snapshots older than the newest one that holds no nixie sandbox. Run it away from the
6-hourly backup, because impd unlocks the repository before each run.

```bash
host_restic forget <short_id> <short_id>
host_restic prune
```

### nixie's backup

nixie stages a set at once after a forget, and the key repository keeps only the newest set's
`keys.db`, so a forgotten item's key leaves the key repository at the job's next run. The data
repository's old snapshots tagged only `nixie` date from before the backup split into two
repositories, and each holds a whole `keys.db`. A forgotten item stays in them until retention drops
the last one taken before the forget.
[Purge a forgotten item](./nixie-backup.md#purge-a-forgotten-item-from-old-snapshots) removes it
sooner.

## Restore from a backup

The `nixie-backup` CronJob ships nixie's backup sets every night to R2, as
[nixie's backup](./nixie-backup.md) describes. A restore also needs the deployment key from the
secrets file, which wraps the record keys in `keys.db`.

**CAUTION:** A restore replaces nixie's records and keys with the backup set's. Every record and
device enrolled after the set is lost. Back up first if the current data still matters.

1. Stop nixie, so nothing writes during the restore:

   ```bash
   ssh root@geoffcloud k3s kubectl -n nixie scale statefulset/nixie --replicas=0
   ssh root@geoffcloud k3s kubectl -n nixie wait --for=delete pod/nixie-0 --timeout=120s
   ```

   Expect `pod/nixie-0 condition met`. nixie writes until its pod stops.

2. Suspend the backup CronJob, so no backup run removes the key snapshot that the restore picks:

   ```bash
   ssh root@geoffcloud "k3s kubectl -n nixie patch cronjob nixie-backup -p '{\"spec\":{\"suspend\":true}}'"
   ssh root@geoffcloud "k3s kubectl -n nixie get cronjob nixie-backup -o 'jsonpath={.status.active}'"
   ```

   Expect `cronjob.batch/nixie-backup patched`, then no output from the second command. When it
   prints a Job, a backup run is still running: run the second command again until it prints
   nothing. A `Main` run can set `suspend` back to `false`, so start none until step 4.

3. Restore with `deploy/nixie/restore-job.yaml`, whose `nixie restore` checks both databases before
   it replaces either. The Job runs the stopped StatefulSet's nixie image in place of `NIXIE_IMAGE`.
   It restores the newest set. Set the `fetch` container's `args: ["ls"]` to list both repositories'
   snapshots first, and `SNAPSHOT` to a data snapshot's ID to restore an older `nixie.db` beside the
   newest `keys.db`, which keeps every forget since. Name a snapshot tagged `set-<sequence>`. The
   script refuses a snapshot tagged only `nixie`, which holds both databases from before the backup
   split into two repositories, so this procedure cannot restore one:

   ```bash
   image=$(ssh root@geoffcloud 'k3s kubectl -n nixie get statefulset nixie -o "jsonpath={.spec.template.spec.containers[?(@.name==\"nixie\")].image}"')
   sed "s#NIXIE_IMAGE#$image#" deploy/nixie/restore-job.yaml | ssh root@geoffcloud k3s kubectl create -f -
   ssh root@geoffcloud k3s kubectl -n nixie logs -f job/<job-name> -c restore
   ```

   Expect `nixie restored nixie.db and keys.db from /tmp/nixie-backup`. A restore that stops before
   that line leaves nixie refusing to start until a restore runs to the end, so run the Job again.

   With `args: ["ls"]`, the `fetch` container prints the snapshots, so read its log in place of the
   `restore` container's:

   ```bash
   ssh root@geoffcloud k3s kubectl -n nixie logs job/<job-name> -c fetch
   ```

4. Start nixie and check it, as step 3 of [Deploy or upgrade](#deploy-or-upgrade) describes, then
   resume the backup CronJob:

   ```bash
   ssh root@geoffcloud k3s kubectl -n nixie scale statefulset/nixie --replicas=1
   ssh root@geoffcloud "k3s kubectl -n nixie patch cronjob nixie-backup -p '{\"spec\":{\"suspend\":false}}'"
   ```

   Expect `cronjob.batch/nixie-backup patched`.

5. Record the restore, with the snapshot ID, the time and the reason, in a cloud issue.

## Renew the certificate

The certificate lives 90 days, and an apply in its last 30 days renews it. Nothing renews it between
applies, so apply at least every 60 days. `bun run ops:preview` shows the Certificate as an update
when an apply would renew it.

## Renew the prod check's kubeconfig

An agent's prod check of nixie reads the cluster with the kubeconfig in vault `nixie`, item
`nixie-prod-kubeconfig`, whose token lasts 90 days
([the prod check's access](../architecture/network/identity-and-credentials.md#owner-and-service-access)). Before the
token expires, store a new one from a 1Password session that reads vault `cloud` and writes vault
`nixie`:

```bash
bun run ops:store-nixie-verify-kubeconfig
```

Expect
`stored op://nixie/nixie-prod-kubeconfig/kubeconfig.yaml; its nixie-verify token expires at <time>`,
with `<time>` 90 days on. Set a reminder for that time.

## Failures

| Symptom                                           | Cause                                    | Fix                                                                  |
| ------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------- |
| `imp_host` unready, `impd did not add the image`  | the token lacks nixie's image ref prefix | set it, as above                                                     |
| `imp_host` unready, `FORBIDDEN` in logs           | the model secret is missing              | add it, as above                                                     |
| `definitions` unready                             | git-sync has no checkout yet             | `k3s kubectl -n nixie logs nixie-0 -c git-sync`                      |
| `definitions` unready for minutes after a start   | nixie seeded before git-sync's checkout  | wait for nixie's next definitions probe                              |
| NixieDefinitionsStale fires                       | git-sync cannot fetch from GitHub        | `k3s kubectl -n nixie logs nixie-0 -c git-sync`                      |
| the pod restarts with `sops could not decrypt`    | the host key is not a recipient          | add it to `.sops.yaml` and run `updatekeys`                          |
| the pod restarts with `nixie refuses the secrets` | a key is missing from the file           | set it, as above                                                     |
| TLS error on the name                             | the certificate expired                  | `bun run ops:up`                                                     |
| the apply fails at `nixie-sandbox-images`         | the Job did not add every sandbox image  | read the Job's log above the failure, fix its cause, and apply again |
| the Job's log shows `not enough 2 MiB pages`      | awake imps fill impd's memory budget     | `host_imp sleep <idle_imp> < /dev/null`, then apply again            |
