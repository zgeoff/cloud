# Previews

Set up a test app that contributors on the tailnet can open from a pull request. Add a Compose stack
with invented data and ask the cloud maintainer to add the repository to the preview GitHub App
installation. Check that the preview link opens the app before you start the review. If you're
setting up a new host or restoring credentials, [set the service up](#set-the-service-up) first. See
[Pull request previews](../architecture/compute/preview-lifecycle.md) for how the service builds,
wakes and removes guests.

## Enable previews for a repository

1. Ask the cloud maintainer to add the repository to the preview GitHub App installation on the
   owner's account. Confirm that the repository appears among the selected repositories. For a
   private repository, grant Contents access to the read-only GitHub token in impd's `gh` secret so
   the guest can fetch the commit. See
   [GitHub's installation instructions](https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app).
2. Add `preview/compose.yaml` and `preview/seed/invented.sql` to your branch. Adapt this example to
   a repository with a root Dockerfile. Configure the app to use `DATABASE_URL`, list the seeded
   plants at `/`, and return `200` at `/healthz` when it can serve requests. Bind the app to
   `0.0.0.0:8080` inside the container so the guest proxy can reach it.

   ```yaml
   x-preview:
     port: 8080
     health: /healthz
   services:
     db:
       image: postgres:17-alpine
       environment:
         POSTGRES_PASSWORD: preview-only
       healthcheck:
         test: [CMD, pg_isready, -h, 127.0.0.1, -U, postgres]
         interval: 1s
         retries: 30
     seed:
       image: postgres:17-alpine
       depends_on:
         db:
           condition: service_healthy
       environment:
         PGPASSWORD: preview-only
       command: [psql, -h, db, -U, postgres, -v, ON_ERROR_STOP=1, -f, /seed/invented.sql]
       volumes:
         - ./seed:/seed:ro
     web:
       build: ..
       depends_on:
         seed:
           condition: service_completed_successfully
       environment:
         DATABASE_URL: postgres://postgres:preview-only@db:5432/postgres
       ports:
         - '8080:8080'
   ```

   ```sql
   CREATE TABLE plants (name text PRIMARY KEY);
   INSERT INTO plants (name) VALUES ('Lemon thyme');
   ```

   Use credentials and data created for the preview. Keep writable test data disposable. When you
   rebuild, the service tries to remove the old stack's volumes before starting the new stack.

3. Push both files to a branch in the repository itself and open a pull request. Expect one preview
   comment from the App's bot. Use [the live check](#check-a-preview-live) to verify the stack.

## Check a preview live

For the host checks, define this helper in a shell with root SSH access to geoffcloud.

```bash
host_imp() { ssh root@geoffcloud podman exec -i imp-host impz "$@"; }
```

1. From a device connected to the tailnet, open the link in the pull request comment. Wait for the
   page to redirect to the guest and check that the app shows the seed data.
2. Change a seed row and push the commit to the open pull request. Expect the bot to update the
   commit in the same comment. Open the comment link again and check for the changed row.
3. Get the imp name from the redirected hostname or from `host_imp ls < /dev/null`. Put that imp to
   sleep, then check that impd lists it as sleeping.

   ```bash
   host_imp sleep '<imp_name>' < /dev/null
   host_imp ls < /dev/null
   ```

4. Open the comment link again. Expect the app to answer and impd to list the imp as running.
5. Close the test pull request. Expect the comment to show **Preview ended**, the comment link to
   return HTTP `410`, and `host_imp ls < /dev/null` to show that the imp is gone.

## Set the service up

Before staging credentials, check that the encrypted `host-secrets` dataset is mounted. Follow
[Switch and check](./tank-cloud.md#switch-and-check) if the mount is missing.

1. Define the `host_imp` helper from [Check a preview live](#check-a-preview-live). Check
   `host_imp secret ls < /dev/null` for `gh` and `preview-model-counted`. If `gh` is missing, pipe
   the approved read-only GitHub token into `host_imp secret add gh --kind github`. If
   `preview-model-counted` is missing, restore it from
   `op://cloud/nixie-model-credential/credential` using its binding in `infra/impd/`. Check that
   both secrets are present before you mint the service token.
2. Keep the saved `imp-token` if it still authenticates. If you lost the file and impd still holds
   its token record, get the owner's approval to revoke that record. Revocation stops the old token
   from authenticating. Run `host_imp token rm preview < /dev/null` to free the name. Once the name
   is free, mint a token and save it in the host credential directory. Pulumi manages the token's
   grantable list after import.

   ```bash
   ssh root@geoffcloud 'set -eu
     dir=/var/lib/tank-cloud/host-secrets/preview
     install -d -m 0700 "$dir"
     test ! -e "$dir/imp-token"
     token=$(podman exec imp-host impz token new preview --scope manage --imps "pv-*" --grantable gh,preview-model-counted)
     test -n "$token"
     (umask 077 && printf "%s\n" "$token" > "$dir/imp-token")
     echo ok' < /dev/null
   ```

   Expect `ok`.

3. For a restore, reuse the App and skip to the credential copy. For a fresh install, generate a
   webhook secret and save it in the `password` field of `preview-webhook-secret` in the `cloud`
   vault. Create the preview GitHub App on the owner's account and limit installation to that
   account. Enable its webhook at `https://preview-webhook.geoff.cloud/webhook` with the saved
   secret. Grant **Contents** read access and **Pull requests** read and write access. Subscribe to
   **Pull request**. In the same vault, save the App's client ID in the `client-id` field of
   `preview-github-app` and its PEM private key as the document `preview-github-app-key`.
4. In Bash with access to the `cloud` vault, copy the GitHub credentials from 1Password to the host
   over SSH standard input. Expect each command to exit successfully and each destination to hold a
   nonempty credential.

   ```bash
   (
     set -e -o pipefail

     put_preview_credential() {
       ssh root@geoffcloud 'set -eu
         dir=/var/lib/tank-cloud/host-secrets/preview
         install -d -m 0700 "$dir"
         umask 077
         cat > "$dir/$1.new"
         test -s "$dir/$1.new"
         mv "$dir/$1.new" "$dir/$1"' sh "$1"
     }

     op read --no-newline op://cloud/preview-webhook-secret/password |
       put_preview_credential webhook-secret
     op read --no-newline op://cloud/preview-github-app/client-id |
       put_preview_credential github-app-client-id
     op document get preview-github-app-key --vault cloud |
       put_preview_credential github-app-key
   )
   ```

5. If the host does not have the unit yet, follow [Switch the host](./workflows.md#switch-the-host).
   When you restart the unit, you interrupt any builds in progress. Restart the unit after staging
   the files and check that the unit reports `active`.

   ```bash
   ssh root@geoffcloud 'systemctl restart preview && systemctl is-active preview'
   ```

6. After the [production apply](./prod-apply.md) installs the route, look for the App's ping in
   **Recent deliveries**. If you find the ping, redeliver it and expect HTTP `204`. If the ping is
   gone, check the next pull request delivery and confirm that the bot posts the link. See
   [GitHub's redelivery instructions](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks).

## Recover a failed preview

1. Open the comment link and read the failed build output. If the App posted no link, check its
   recent deliveries and the preview journal. If the installation lookup returns HTTP `404`, check
   the repository's access in the App installation before redelivering the event.

   ```bash
   ssh root@geoffcloud journalctl -u preview -n 50 --no-pager
   ```

2. If a build cannot use the broker, check the preview token's grantable secrets and the `gh`
   credential's access to the repository. If the stack fails to start, inspect its containers.

   ```bash
   host_imp exec '<imp_name>' -- docker compose -f /srv/preview/preview/compose.yaml ps --all < /dev/null
   ```

   Use the container status to find the failing service. If Compose starts but the proxy cannot
   reach the app, check that the published guest port matches `x-preview.port` and that the app
   serves `x-preview.health` through that port.

3. Push the fix and reopen the comment link. After fixing a host or credential problem with no code
   change, use the retry link on the failed page. Expect the app to open.

## Disable previews for a repository

1. If the repository is missing from the App installation, add it back so GitHub can deliver the
   close event. Close or merge the open pull requests with previews. Open each link to check that
   the preview has ended, and confirm that its imp disappears. If a close delivery failed, fix the
   failure and redeliver the event.
2. Remove the repository from the App installation. Expect it to disappear from the selected
   repositories.

## Check the preview's model spend cap

1. If the app in a working preview uses the broker's model route, ask the app for a model reply.
   Expect a reply and a `proxy.started` entry for the imp in the preview journal on the first model
   call that starts its proxy.
2. If the preview reaches its cap and you need to continue the test, increase
   `services.preview.spendCap.limitDollars` in the host configuration and follow
   [Switch the host](./workflows.md#switch-the-host). Retry the call and check that the preview can
   spend the added budget. See
   [Model spend](../architecture/compute/model-spend.md#preview-routes-and-counts).

## Remove a duplicate repository webhook

1. If a repository still has its own webhook for `https://preview-webhook.geoff.cloud/webhook`,
   check that the bot posts a preview link when GitHub sends the event to the App. Remove the
   duplicate webhook in the repository's settings. Check that the next pull request update reaches
   the App.
2. If the old `preview-github-token` still exists, confirm that it has no consumers before you
   revoke it in GitHub. Once GitHub no longer lists the token, remove the `preview-github-token`
   item in the `cloud` vault and the `github-token` file in the host's preview credential directory.
