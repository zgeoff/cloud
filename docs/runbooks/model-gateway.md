# Operate the model gateway

Wait until Nixie is idle before you set up or rotate gateway credentials, deploy routes, or change
the gateway release. Get the owner's approval for spending changes. Ask the owner to sign in to
ChatGPT when you add a plan route. Keep model work paused until you verify the rollout or reconcile
missing spend. See [Model spend](../architecture/compute/model-spend.md).

## Check gateway status

1. Send the bearer header on stdin from the host's token file because the host journal records SSH
   commands.

   ```bash
   bun run ops:host -- 'printf "Authorization: Bearer %s\n" "$(cat /var/lib/tank-cloud/host-secrets/model-gateway/control-token)" |
     curl --fail-with-body -sS -H @- http://127.0.0.1:8790/status' < /dev/null
   ```

   Expect HTTP 200. If only Nixie fails, check token agreement and the control relay path from the
   pod. If the pod reaches the listener but rejects the reply, compare the running Nixie release's
   schema with the gateway's reply.

## Set up the control token

1. In the idle window, stage the vault's `model-gateway-control` credential in the host's configured
   `tokenFile` because the gateway can skip startup if the file is missing. For a first install,
   create a random 32-byte hex credential in the vault if the item is missing. Pass the value on
   stdin with tracing off. Validate the complete key in a root-only temporary file beside the
   destination. Then replace the destination file atomically. Expect a root-owned file with mode
   `0400`.
2. Use [Change a secret](./nixie.md#change-a-secret) to stage the same value at
   `["settings"]["gateway-control"]` because Nixie can pause while the tokens differ. On a disk
   restore, use the existing vault item that matches the encrypted setting. Expect the host and pod
   copies to come from the same value.
3. Start the listener before deploying the pod because Nixie cannot read spend if the pod starts
   first. If the intended unit is installed and stopped, run
   `bun run ops:host -- 'systemctl start model-gateway' < /dev/null`. For a host change, merge it
   while compatible pods run, and the `Main` run switches the host. If the data disk is lost,
   [recover it](./restore-geoff-cloud.md#recover-the-data-disk). Before deploying the pod,
   [check gateway status](#check-gateway-status) on the host. Then check that Nixie can read status.

## Rotate the control token

1. Keep the previous vault value recoverable until both copies agree. Prepare a PR that changes only
   the encrypted token, so the release replaces only that Secret. Expect the PR to be ready to merge
   before restarting the gateway.
2. You can interrupt replies if you restart the gateway during model work. In one idle window,
   [stage the host copy](#set-up-the-control-token) using step 1 and run
   `bun run ops:host -- 'systemctl restart model-gateway' < /dev/null`. Expect
   [status](#check-gateway-status) to answer with the new token.
3. Get the PR merged and [watch the apply](./prod-apply.md#read-a-run) in the same window because
   Nixie can pause until the pod is replaced with one that uses the new token. Expect Nixie to read
   status and clear the token-related pause. If the rollout fails, check which token the running pod
   uses. Finish the rollout or match the host token to the live pod and restart the gateway. Keep
   work paused until the host and pod use the same token.

## Add a model profile

1. Follow [the impd secret and grant procedure](./nixie.md#add-nixies-model-secrets-to-impd) because
   a profile can fail at startup if its secret is missing or the token cannot grant the secret.
   Expect the gateway upstream in the secret listing and the new name under the Nixie token.
2. In one PR, put the profile in `deploy/nixie/config.yaml`, add its route, and add the grant from
   step 1. Put an OpenRouter route in `nixos/hosts/geoffcloud/model-routes.json`, and any other
   route in `nixos/hosts/geoffcloud/configuration.nix` under `services.model-gateway.routes`. Give
   the route the profile's ID, and give an OpenRouter route the profile's `provider_pin` as its
   `providerPin`. The `check:model-routes` check fails the PR when a profile with a `provider_pin`
   has no route in `model-routes.json`, or when a route's `providerPin` differs from its profile's
   `provider_pin`. The `Main` run switches the host to the merge's commit and then applies the
   profile, so the profile never reaches nixie before its route. A switch that restarts the gateway
   interrupts replies in progress for up to 30 seconds, so merge in an idle window. If the switch
   holds, follow
   [Read a held, failed or skipped switch](./prod-apply.md#read-a-held-failed-or-skipped-switch).
   When the run ends, check the route's `provider` under `routes` in
   [status](#check-gateway-status), and verify any plan login.
3. [Check the deploy](./nixie.md#check-a-deploy). Verify that Nixie reads spend through the relay
   and the next billable reply increases the route and provider totals.

## Send Nixie's model requests through the gateway

1. Get the owner's approval to rebind the secret because rebinding drops existing grants. In an idle
   window, load the [Nixie helpers](./nixie.md#set-up-the-commands) and run
   `host_imp token ls < /dev/null`. Record every name the `nixie` token can grant before changing
   the binding.
2. When you rebind the secret, existing sandboxes lose access to it. Repeat the
   [secret setup](./nixie.md#add-nixies-model-secrets-to-impd) with `--replace --rebind`. Expect the
   gateway upstream in the secret listing.
3. Run `host_imp token set nixie --grantable '<recorded_names>' < /dev/null` with the full
   comma-separated list. The command replaces the token's list of secrets it can grant. If the
   update fails, keep work paused and retry with the recorded list. Verify that the token can grant
   the rebound secret again. Nixie replaces the sandboxes whose grants impd revoked.

## Add the ChatGPT plan route

1. Stage each configured route key from its vault item as in
   [Set up the control token](#set-up-the-control-token). The gateway cannot start if a plan key is
   missing. Use that same key in impd for the profile. For a disk restore, stage the existing keys
   before switching. Expect the host files and impd secrets to be ready before the route switch.
2. Have the owner sign in before you merge the route, because the `Main` run deploys the client
   right after it switches the host, and the gateway rejects plan requests on a route without a
   login. On the host, copy the config named in `systemctl show -P ExecStart model-gateway` to a
   temporary file that the `model-gateway` user can read, and set the new route in the copy with its
   `login` paths. The login command reads only the route's login file path from it. Run
   `runuser -u model-gateway -- model-gateway chatgpt-login --config <temporary_config_file> --route <route_id>`.
   Have the owner
   [approve the device code](https://github.com/zgeoff/nixie/blob/v0.121.0/docs/runbooks/chatgpt-plan-login.md#sign-the-route-in).
   If the code expires, run the command again. Expect `Signed in`, then delete the temporary file.
3. Pause the tasks that use the profile before you merge, because the gateway refuses the running
   client's requests from the host switch until the new client starts. After the switch, expect
   `"status": "active"` for the route at `/chatgpt-logins` using the same request as
   [status](#check-gateway-status). Resume the tasks once the client is deployed.

## Raise a daily spending limit

1. Raising a limit can increase charges. Read [status](#check-gateway-status) and identify which
   limit stopped the call. Ask the owner to approve the target and amount. Use Nixie's raise within
   its daily cap. Use the host override only for an approved amount above that cap.
2. When you raise a provider's limit, you affect every route under that provider. On the host, use
   the active config path from `systemctl show -P ExecStart model-gateway` and run
   `runuser -u model-gateway -- model-gateway raise --config <config_file> --provider <provider_id> --dollars <dollars>`.
   Use `--route <route_id>` for a route with its own limit. Expect `override.written` and the
   approved limit in status for the current day.

## Clear the `lost` flag

1. Keep work idle while you reconcile spend. After you clear `lost`, the gateway uses the stored
   totals to enforce spending limits again. Check the journal for `count.lost`,
   `counter.write_failed`, or `counter.mark_failed` and fix the cause. Reconcile affected periods
   against provider usage. For a ChatGPT plan, use the route's API rates when you can recover token
   usage. If a total is unreliable, keep work paused and take the spending decision to the owner.
2. Replace each total with a separate correction. With the control listener running, send
   authenticated `POST /count` for each affected route and provider period. Use that period's
   current `start` from status. Expect `replacedDollars`. Read status again to verify all corrected
   totals. If a period ended during the correction, reread status and reconcile the periods still in
   force.
3. Get the owner's approval to clear the flag. An incomplete edit to the store can prevent the
   gateway from starting. Stop `model-gateway`, save a fresh copy of
   `/var/lib/model-gateway/store.json`, and remove only the top-level `lost` field. Replace the
   store atomically with its owner and mode preserved. If the edit fails, verify the store or
   restore the marked copy before starting the gateway. Expect `"lost": false` and the reconciled
   totals after a successful restart.

## Upgrade the gateway

1. Once Nixie requires the upgraded gateway, you cannot fall back to the old one. Check what both
   Nixie releases accept and read the target release's
   [database rollback rules](https://github.com/zgeoff/nixie/blob/v0.152.0/docs/runbooks/upgrades.md#past-a-declared-break).
   Put the gateway upgrade and the Nixie deployment in separate PRs, gateway first, so the client
   never deploys before the gateway checks pass. On a host-first rollout, expect the running Nixie
   release to work with the upgraded gateway. If the releases cannot overlap, stop and agree on a
   maintenance window with the owner.
2. The upgraded gateway can migrate the store. While work is idle, back up
   `/var/lib/model-gateway/store.json` for rollback and preserve its owner and mode. Then merge the
   upgrade, and [watch the run](./prod-apply.md#read-a-run) switch the host. Expect
   [status](#check-gateway-status) to answer and the running Nixie release to accept the reply. If
   either check fails, decide whether to roll back while the old gateway is still usable.
3. The new pod can close the rollback window on startup.
   [Deploy Nixie](./nixie.md#deploy-or-upgrade) only after the gateway checks pass. Expect both the
   gateway and the pod to report ready.

## Roll back the gateway

1. Confirm that the running Nixie release accepts the old gateway because Nixie can stop working
   with an incompatible gateway. If a client rollback would cross a declared database break, fix the
   gateway in place. Otherwise get the host revert merged and run
   `bun run ops:switch-host -- --build-only` from clean `main` at `origin/main`. Expect a system
   path before you stop the service.
2. Restoring the pre-upgrade backup discards later spend and sandbox counts. Get the owner's
   approval before restoring. While work is idle, stop the gateway and save its current store in
   case you need to restart the newer gateway. Restore the pre-upgrade copy atomically with its
   owner and mode. Check that you have both copies.
3. Run `bun run ops:switch-host` from the checked revision. If the switch fails, check the
   configured command with `systemctl show -P ExecStart model-gateway` because the switch can fail
   after activation. If the newer unit is still configured, restore the newer store before starting
   the gateway. Expect status to answer from the intended binary with its matching store.
4. Reconcile spend since the backup using step 2 of [Clear the `lost` flag](#clear-the-lost-flag).
   After a rollback, the gateway can let work run against stale totals or limits. Check active
   limits and get owner approval to reapply any required override. Expect `"lost": false`, corrected
   totals and the approved limits before resuming work.
