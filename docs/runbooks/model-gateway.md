# Operate the model gateway

Wait until Nixie is idle before you set up or rotate gateway credentials, deploy routes, or change the gateway release. Get the owner's approval for spending changes. Ask the owner to sign in to ChatGPT when you add a plan route. Keep model work paused until you verify the rollout or reconcile missing spend. See [Model spend](../architecture/compute/model-spend.md).

## Check gateway status

1. The host journal records SSH commands. Send the bearer header on stdin from the host's token file.

   ```bash
   bun run ops:host -- 'printf "Authorization: Bearer %s\n" "$(cat /var/lib/tank-cloud/host-secrets/model-gateway/control-token)" |
     curl --fail-with-body -sS -H @- http://127.0.0.1:8790/status' < /dev/null
   ```

   Expect HTTP 200. If only Nixie fails, check token agreement and the control relay path from the pod. If the pod reaches the listener but rejects the reply, compare the running Nixie release's schema with the gateway's reply.

## Set up the control token

1. The gateway can skip startup when its token file is missing. In the idle window, stage the vault's `model-gateway-control` credential in the host's configured `tokenFile`. For a first install, create a random 32-byte hex credential in the vault if the item is missing. Pass the value on stdin with tracing off. Validate a complete key in a root-only temporary file beside the destination before replacing it atomically. Expect a root-owned file with mode `0400`.
2. Nixie can pause while the tokens differ. Use [Change a secret](./nixie.md#change-a-secret) to stage the same value at `["settings"]["gateway-control"]`. On a disk restore, use the existing vault item that matches the encrypted setting. Expect the host and pod copies to come from the same value.
3. A pod that starts before the listener cannot read spend. If the intended unit is installed and stopped, run `bun run ops:host -- 'systemctl start model-gateway' < /dev/null`. For a host change, run `bun run ops:switch-host` from [checked `main`](../architecture/deployment/host-switches.md#the-checked-commit) while compatible pods run. If the data disk is lost, [recover it](./restore-geoff-cloud.md#recover-the-data-disk). Expect [status](#check-gateway-status) on the host before deploying the pod, then check that Nixie reads it.

## Rotate the control token

1. Keep the previous vault value recoverable until both copies agree. Prepare a PR that changes only the encrypted token so the production guard can pass the Secret replacement. Expect the PR to be ready to merge before restarting the gateway.
2. A restart during model work can interrupt replies. In one idle window, [stage the host copy](#set-up-the-control-token) using step 1 and run `bun run ops:host -- 'systemctl restart model-gateway' < /dev/null`. Expect [status](#check-gateway-status) to answer with the new token.
3. Nixie can pause until the pod rolls. Get the PR merged and [watch the apply](./prod-apply.md#read-a-run) in the same window. Expect Nixie to read status and clear the token-related pause. If the rollout fails, check which token the running pod uses. Finish the rollout or match the host token to the live pod and restart the gateway. Hold work until both sides agree.

## Add a model profile

1. A profile can fail at startup if its secret is missing or the token cannot grant it. Follow [the impd secret and grant procedure](./nixie.md#add-nixies-model-secrets-to-impd). Expect the gateway upstream in the secret listing and the new name under the Nixie token.
2. An automatic apply can roll the client before the route exists. Confirm the [apply is held](./prod-apply.md#answer-a-held-run) or land the host change first. In the idle window, run `bun run ops:switch-host` from [checked `main`](../architecture/deployment/host-switches.md#the-checked-commit). If the switch fails, check the active config before proceeding. Expect [status](#check-gateway-status) to show the route under its provider. Verify any plan login before deploying the client.
3. A working host listener leaves the pod's relay path untested. [Apply the client change](./prod-apply.md) and [check the deploy](./nixie.md#check-a-deploy). Expect Nixie to read spend and the route to count the next real request.

## Send Nixie's model requests through the gateway

1. Rebinding drops existing grants. Get the owner's approval. In an idle window, load the [Nixie helpers](./nixie.md#set-up-the-commands) and run `host_imp token ls < /dev/null`. Record every name the `nixie` token can grant before changing the binding.
2. Existing sandboxes lose their access to the rebound secret. Repeat the [secret setup](./nixie.md#add-nixies-model-secrets-to-impd) with `--replace --rebind`. Expect the gateway upstream in the secret listing.
3. A partial list removes access to omitted secrets. Run `host_imp token set nixie --grantable '<recorded_names>' < /dev/null` with the full comma-separated list. If the update fails, keep work paused and retry from that list. Expect the token to grant the rebound name again. Nixie replaces affected sandboxes as it needs them.

## Add the ChatGPT plan route

1. A missing plan key prevents gateway startup. Stage each configured route key from its vault item using the host method in [Set up the control token](#set-up-the-control-token). Use that same key in impd for the profile. For a disk restore, stage the existing keys before switching. Expect the host files and impd secrets to be ready before the route switch.
2. A route without a login rejects plan requests. After the host switch, take the config path from `systemctl show -P ExecStart model-gateway` on the host and run `runuser -u model-gateway -- model-gateway chatgpt-login --config <config_file> --route <route_id>`. Have the owner [approve the device code](https://github.com/zgeoff/nixie/blob/v0.121.0/docs/runbooks/chatgpt-plan-login.md#sign-the-route-in). If the code expires, run the command again. Expect `"status": "active"` for the route at `/chatgpt-logins` using the same request as [status](#check-gateway-status). Then deploy the client.

## Raise a daily spending limit

1. A raise can let more work incur charges. Read [status](#check-gateway-status) and identify which limit stopped the call. Ask the owner to approve the target and amount. Use Nixie's raise within its daily cap. Use the host override only for an approved amount above that cap.
2. A provider raise affects every route under that provider. On the host, use the active config path from `systemctl show -P ExecStart model-gateway` and run `runuser -u model-gateway -- model-gateway raise --config <config_file> --provider <provider_id> --dollars <dollars>`. Use `--route <route_id>` for a route with its own limit. Expect `override.written` and the approved limit in status for the current day.

## Clear the `lost` flag

1. Clearing `lost` reopens model access against the stored totals. Keep work idle. Check the gateway journal for `count.lost`, `counter.write_failed`, or `counter.mark_failed` and fix the cause. Reconcile affected periods against provider usage. For a ChatGPT plan, use the route's API rates when you can recover token usage. If you cannot establish a reliable total, keep work paused and take the spending decision to the owner. Expect a reconciled total for each affected period before editing the store.
2. A correction replaces one total. With the control listener running, send authenticated `POST /count` for each affected route and provider period. Use that period's current `start` from status. Expect `replacedDollars` and read status again to verify all corrected totals. If a period ended during the correction, reread status and reconcile the periods still in force.
3. An incomplete store edit can prevent startup. Get owner approval to clear the mark. Stop `model-gateway`, save a fresh copy of `/var/lib/model-gateway/store.json`, and remove only the top-level `lost` field. Replace the store atomically with its owner and mode preserved. If the edit fails, verify the store or restore the marked copy before starting the gateway. Expect `"lost": false` and the reconciled totals after a successful restart.

## Upgrade the gateway

1. Once Nixie requires the upgraded gateway, you cannot fall back to the old one. Check what both Nixie releases accept and read the target release's [database rollback rules](https://github.com/zgeoff/nixie/blob/v0.152.0/docs/runbooks/upgrades.md#past-a-declared-break). Keep the client deployment separate when it would otherwise apply before the host switch. Expect a host-first rollout that the running Nixie release can tolerate. If the releases cannot overlap, stop and agree on a maintenance window with the owner.
2. A store backup taken during model work can miss charges. In the idle window, copy `/var/lib/model-gateway/store.json` with its owner and mode to a fresh versioned backup. Run `bun run ops:switch-host` from [checked `main`](../architecture/deployment/host-switches.md#the-checked-commit). Expect [status](#check-gateway-status) to answer and the running Nixie release to accept it. If either check fails, decide whether to roll back while the old gateway is still usable.
3. The new pod can close the rollback window on startup. [Deploy Nixie](./nixie.md#deploy-or-upgrade) only after the gateway checks pass. Expect both the gateway and the pod to report ready.

## Roll back the gateway

1. An older gateway can leave Nixie unable to work. Confirm that the running Nixie release accepts the old gateway. If a client rollback would cross a declared database break, fix the gateway in place. Otherwise get the host revert merged and run `bun run ops:switch-host -- --build-only` from clean `main` at `origin/main`. Expect a system path. Confirm [check coverage](../architecture/deployment/host-switches.md#the-checked-commit) before stopping the service.
2. Restoring the backup discards spend and sandbox counts written after it. Get the owner's approval before restoring. In the idle window, stop the gateway and keep a fresh copy of the current store. Restore the pre-upgrade copy atomically with its owner and mode. Expect both snapshots to be available for recovery.
3. A switch can fail after activation. Run `bun run ops:switch-host` from the checked revision. If it fails, inspect `systemctl show -P ExecStart model-gateway`. If the newer unit is still configured, restore the newer store before starting it. Expect status to answer from the intended binary with its matching store.
4. The reverted gateway can admit work against stale totals or limits. Reconcile post-backup spend using step 2 of [Clear the `lost` flag](#clear-the-lost-flag). Check active limits and get owner approval to reapply any required override. Expect `"lost": false`, corrected totals and the approved limits before resuming work.
