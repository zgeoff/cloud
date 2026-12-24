# Operate pull request previews

Before enabling previews, ask the owner to grant the GitHub App access to the repository. For a
private repository, get a separate grant to clone it. On a new or restored host, stage the
credentials before starting the preview service. If you can't find the bot's preview link, check the
App's webhook deliveries first. Before removing App access, verify that each preview guest is gone
after you close its pull request. See the
[preview lifecycle](../architecture/compute/preview-lifecycle.md).

## Enable previews for a repository

1. If the repository is missing from the host's `services.preview.repos`, add it and land the
   change. The `Main` run switches the host. Ask the owner to
   [install the preview GitHub App or update its installation](https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app)
   for only the repositories where you want to enable previews. Check that the repository is on the
   host allowlist and in the App installation.
2. Every preview guest can use the broker's shared `gh` grant. For a private repository, tell the
   owner which guests gain read access. Ask the owner to grant the `gh` token **Contents** read
   access to that repository. Expect the repository in the token's access list.
3. Your first visit to the link can start a build that runs the pull request's code. Use a pull
   request whose branch is in the same repository. Check that the code is approved for the shared
   grants and that the head commit contains `preview/compose.yaml`. Open the bot link from the
   tailnet. Expect the app to load.

## Set the service up

1. Before writing any credentials, [check that ZFS is mounted](./tank-cloud.md#switch-and-check) at
   `/var/lib/tank-cloud/host-secrets`. If the mount is missing, you can write credentials to the
   root disk.
2. When you restore the service, reuse the App and its saved credentials. If you replace the App,
   the bot gets a new identity and the old bot's comments stay in place. For a fresh install, ask
   the owner to register a private GitHub App with **Contents** read access and **Pull requests**
   read and write access. Subscribe to **Pull request** events and set the webhook URL to
   `https://preview-webhook.geoff.cloud/webhook`. Save the matching webhook secret, client ID and
   PEM key in the `cloud` vault items in step 4. Check that you can read all three vault entries
   before staging the credentials.
3. If you revoke an impd token, its saved value stops working immediately. Before minting a token,
   run `impz secrets list` inside imp-host to check for `gh` and `preview-model-counted`. Restore
   missing secrets with `impz secrets add` through standard input. Use the approved read-only GitHub
   token with `--kind github` for `gh`. For `preview-model-counted`, use `NIXIE_MODEL_CREDENTIAL`
   from `.env` and the binding in `infra/impd/`. Reuse a saved `imp-token` that still authenticates.
   If the value is lost and the record remains, get owner approval before revoking the record with
   `bun run ops:host -- 'podman exec imp-host impz tokens remove preview'`. Move any unusable token
   file aside on the encrypted dataset. Mint the token once the name is free and the file is absent.

   ```bash
   bun run ops:host -- 'set -eu
     mountpoint -q /var/lib/tank-cloud/host-secrets
     dir=/var/lib/tank-cloud/host-secrets/preview
     install -d -m 0700 "$dir"
     test ! -e "$dir/imp-token"
     umask 077
     # --human prints the token alone
     token=$(podman exec imp-host impz tokens create preview --scope manage --imps "pv-*" --grantable gh,preview-model-counted --human)
     test -n "$token"
     printf "%s\n" "$token" > "$dir/imp-token.new"
     mv "$dir/imp-token.new" "$dir/imp-token"'
   ```

   Run `impz tokens list` inside imp-host and check that the `preview` record has both grants. Check
   that `imp-token` is nonempty. After minting, if the record exists without a usable token file,
   check for a usable staged file before revoking the record.

4. If you copy only some of the App credentials, you can leave them out of sync. Run the block in
   Bash with tracing off and access to the `cloud` vault. Pass the credentials over SSH standard
   input.

   ```bash
   (
     set -e -o pipefail
     put() {
       local name=$1 value
       shift
       value=$("$@") || return
       test -n "$value" || return
       printf '%s\n' "$value" | bun run ops:host -- "set -eu
         mountpoint -q /var/lib/tank-cloud/host-secrets
         cd /var/lib/tank-cloud/host-secrets
         install -d -m 0700 preview
         cd preview
         umask 077
         cat > '$name.new'
         test -s '$name.new'
         mv '$name.new' '$name'"
     }
     put webhook-secret op read --no-newline op://cloud/preview-webhook-secret/password
     put github-app-client-id op read --no-newline op://cloud/preview-github-app/client-id
     put github-app-key op document get preview-github-app-key --vault cloud
   )
   ```

   Expect all three copies to succeed. If one fails, fix the cause and rerun the block before
   starting preview.

5. Restarting preview can interrupt builds. Once all four files are staged, follow
   [Switch the host](./host-switches.md#prepare-and-switch) if the unit is missing. If the unit is
   installed, run `bun run ops:host -- 'systemctl restart preview && systemctl is-active preview'`.
   Expect `active`. Once the webhook route is in [production](./prod-apply.md), expect HTTP `204`
   when you redeliver the App's ping. If the ping has expired, check for a bot comment on the next
   eligible pull request.

## Recover a failed preview

1. If you replay an older event, the link can point to a stale commit again. If the bot comment is
   missing or stale, check the App's **Recent deliveries** and run
   `bun run ops:host -- 'journalctl -u preview -n 50 --no-pager'`. If GitHub sent nothing, check the
   App subscription and repository selection. If GitHub reports a connection failure, check the
   production route and whether preview is active. For HTTP `401` with `signature mismatch`, check
   that the App and host use the same webhook secret. For a GitHub installation lookup that returns
   `404`, check the repository selection. If an event from opening a pull request or pushing a
   commit returns `204` without a comment, check the host allowlist, the head repository and the
   Compose file at the delivered commit. After the fix,
   [redeliver the event for the current head of the open pull request](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks#redelivering-github-app-webhooks).
   If the delivery expired, check the next push. Expect the bot comment to show the current head.
2. Rebuilding can delete the old Compose volumes. If the link shows **Preview failed**, read the
   build output on that page. If the guest cannot clone a private commit, check the broker grant and
   the repository access on `gh`. Push a code fix and reopen the link. For a host or credential fix,
   use **Retry the boot**. Expect the app to load.

## Disable previews for a repository

1. Get the owner's approval before you close a pull request, because closing it can delete its
   preview guest and disk. Keep the repository on the host allowlist and in the App installation
   until cleanup finishes. Restore either entry first if it was removed. Close the pull requests
   with previews. Check each link for HTTP `410`. The link can return `410` before cleanup finishes,
   so also check that each guest is absent from `impz list` inside imp-host. If either check fails,
   fix the delivery or cleanup error and redeliver the close event. If GitHub no longer offers the
   close delivery, ask the owner before reopening and closing the pull request to send a fresh one.
2. Once the owner removes the repository from the App, GitHub stops sending events for that
   repository. After both cleanup checks pass for every preview, ask the owner to remove the
   repository from the installation and withdraw any `gh` access granted solely for previews. Expect
   the repository to disappear from the installation and the token's repository access.
