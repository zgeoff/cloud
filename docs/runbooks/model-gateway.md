# Operate the model gateway

When you connect a production nixie model profile to the gateway, rotate the control token, or
recover the spend store, run workstation commands in Bash from the cloud checkout. Restart the
gateway only when nixie has no model work in progress. For how the host, broker and nixie use the
gateway, see [Model spend](../architecture/compute/model-spend.md).

## Read the status

1. From your workstation, read the control listener on the host. Pass the bearer header on standard
   input to keep it out of the SSH command and the host journal.

   ```bash
   ssh root@geoffcloud bash -s <<'EOF_STATUS'
   printf 'Authorization: Bearer %s\n' "$(cat /var/lib/tank-cloud/host-secrets/model-gateway/control-token)" \
     | curl --fail-with-body -sS -H @- http://127.0.0.1:8790/status
   EOF_STATUS
   ```

   Expect HTTP 200. Check `lost` before trusting the totals and check the route and its provider for
   the limit in force.

2. If the host gets HTTP 200 but nixie reports `unreachable`, check that the pod uses the same
   token. Check the relay socket `model-gateway-control-relay.socket`, the host firewall admission,
   and nixie's egress policy. If nixie reports that the reply is invalid, check the gateway's status
   schema against the deployed nixie release. Expect nixie to clear the spending pause when it can
   read a valid status and the stop clears.

## Set up the control token

1. Before the first host switch, create `model-gateway-control` in the `cloud` vault. Expect an item
   with a concealed `credential` field.

   ```bash
   openssl rand -hex 32 | jq -R '{title: "model-gateway-control", category: "API_CREDENTIAL",
     fields: [{id: "credential", label: "credential", type: "CONCEALED", value: .}]}' \
     | op item create --vault cloud - > /dev/null
   ```

2. In Bash, define the installer and use it to stage the host copy. It replaces the destination only
   after it reads a complete key. Expect `ok`.

   ```bash
   install_gateway_key() (
     set -o pipefail
     op read "op://cloud/$1/credential" | tr -d '\n' | ssh root@geoffcloud "
       set -eu
       install -d -m 0700 /var/lib/tank-cloud/host-secrets/model-gateway
       cd /var/lib/tank-cloud/host-secrets/model-gateway
       umask 077
       staged=\$(mktemp)
       cat > \"\$staged\"
       test \"\$(wc -c < \"\$staged\")\" -eq 64
       grep -Eq '^[[:xdigit:]]{64}\$' \"\$staged\"
       chmod 0400 \"\$staged\"
       mv -T \"\$staged\" '$2'
       echo ok
     "
   )
   install_gateway_key model-gateway-control control-token
   ```

3. Follow [Change a secret](./nixie.md#change-a-secret) to set `["settings"]["gateway-control"]` in
   `deploy/nixie/secrets.sops.yaml` from the same item. Stage the host token and
   [switch the host](./workflows.md#switch-the-host) before deploying nixie against it. Expect
   `/status` to answer before the pod starts and nixie to read it through the relay after startup.

## Rotate the control token

While the host and pod use different tokens, nixie can pause with the reason `unreachable`. Change
both copies in the same idle window.

1. In Bash, replace the vault item's value. Expect the edit to exit zero. The template carries the
   value through a file descriptor.

   ```bash
   op item edit model-gateway-control --vault cloud --template <(openssl rand -hex 32 | tr -d '\n' \
     | jq --rawfile value /dev/stdin '(.fields[] | select(.id == "credential") | .value) = $value' \
       <(op item get model-gateway-control --vault cloud --format json)) > /dev/null
   ```

2. Prepare the PR with the new encrypted nixie copy using the same key as in
   [Set up the control token](#set-up-the-control-token). Keep the PR to the secrets file so the
   apply guard can pass the Secret replacement.
3. Run `install_gateway_key model-gateway-control control-token`, then run
   `ssh root@geoffcloud systemctl restart model-gateway < /dev/null`. Expect
   [status](#read-the-status) to answer with the host's new token.
4. Merge the PR and watch the [prod apply](./prod-apply.md). Expect the nixie pod to roll, read the
   gateway's status, and clear any pause caused by the token mismatch.

## Add a model profile

1. In one PR, pair a profile in `deploy/nixie/config.yaml` with a route under
   `services.model-gateway` in `nixos/hosts/geoffcloud/configuration.nix`. Use the same ID and model
   on both sides. Put the prices in the route and use a profile base URL without a path. Follow the
   existing `anthropic` or `openrouter` entries. For OpenRouter, keep fallbacks disabled and match
   the profile's `provider_pin` to the route's `providerPin`. Price the route for the endpoints that
   pin allows.
2. For a new provider, send a plain and a streamed request through a local gateway running the
   pinned release before you deploy. Expect both replies to increase the count without setting
   `lost`.
3. Before the merge,
   [add the profile's model secret to impd](./nixie.md#add-nixies-model-secrets-to-impd). Expect its
   upstream to be `http://10.88.0.1:8789`, which must match the rendered `spendStop.modelURL`. Add
   the secret's name to nixie's grantable list in `infra/impd/build-impd-token-specs.ts` and update
   the matching test expectation. Keep the existing names so existing sandboxes keep their grants.
4. Merge the PR and [read the held plan](./prod-apply.md#answer-a-held-run). Expect the nixie
   rollout and the grantable list update. [Switch the host](./workflows.md#switch-the-host) first
   and check that [status](#read-the-status) lists the route under the intended provider. Apply the
   held plan after the gateway serves the route.
5. [Check the nixie deploy](./nixie.md#check-a-deploy) and confirm that impd lists the new name
   under the `nixie` token. When normal work uses the route, expect its count to rise.

## Send nixie's model requests through the gateway

Pulumi renders `spendStop` for nixie. If a broker secret points elsewhere, repair its binding to
match the rendered model URL.

1. Wait for nixie's work to stop. Load the [nixie runbook helpers](./nixie.md#set-up-the-commands)
   and record the `nixie` token's full grantable list with `host_imp token ls < /dev/null`.
2. Repeat the [model secret setup](./nixie.md#add-nixies-model-secrets-to-impd) for the affected
   secret with `--replace --rebind`. Rebinding drops that secret's grants and invalidates the
   token's entry for its old binding. Expect the secret to list the gateway upstream afterward.
3. Run `host_imp token set nixie --grantable '<recorded_names>' < /dev/null` with the full
   comma-separated list from step 1. Expect the token to cover the rebound secret again. Nixie
   retires sandboxes whose grants no longer match and replaces them when it needs them. Check
   readiness and spend as in [Add a model profile](#add-a-model-profile).

## Add the ChatGPT plan route

1. Use the existing `gpt-6-luna` profile and route as the pair to follow. Give each plan route its
   own key and login file. Before the switch, create the key in `cloud` using the token creation
   command with the route key's item name. For `gpt-6-luna`, stage it with
   `install_gateway_key model-gateway-gpt-6-luna-route-key gpt-6-luna-route-key`. Expect `ok`. A
   missing route key prevents the whole gateway from starting.
2. Put the same key in the profile's impd model secret using
   [the model secret setup](./nixie.md#add-nixies-model-secrets-to-impd). For another plan profile,
   use its own credential item in that procedure. Deploy the route, grantable name and profile in
   the order in [Add a model profile](#add-a-model-profile).
3. Follow
   [Sign the route in](https://github.com/zgeoff/nixie/blob/v0.121.0/docs/runbooks/chatgpt-plan-login.md#sign-the-route-in)
   on `geoffcloud`. Get the config path from `systemctl show -P ExecStart model-gateway` and run the
   login command as `runuser -u model-gateway --`. To verify the login, use the
   [status command](#read-the-status) with `/chatgpt-logins` in place of `/status`. Expect
   `"status": "active"` for the route.

## Raise a day past its cap

1. Read [status](#read-the-status) to identify the provider or route that hit its day limit. Use the
   host override for a raise beyond the cap shown in nixie.
2. On `geoffcloud`, get the active config path and run the override as the unit's user. Substitute
   the provider ID and the new daily dollar limit. For a route with its own limit, use
   `--route <route_id>` in place of `--provider <provider_id>`.

   ```bash
   config=$(systemctl show -P ExecStart model-gateway | grep -o '/nix/store/[^ ]*model-gateway.yaml')
   runuser -u model-gateway -- model-gateway raise --config "$config" \
     --provider '<provider_id>' --dollars '<dollars>'
   ```

   Expect `override.written` and the new limit in [status](#read-the-status). The override ends with
   that day. For a different monthly limit, change the host configuration and switch the host.

## Clear the lost mark

Clearing `lost` reopens model access. Reconcile the affected counts first so nixie resumes against
the spend you can account for.

1. Read `journalctl -u model-gateway` on the host for `count.lost` or `counter.write_failed`. Check
   the provider's usage for the affected periods. Fix the cause before clearing the mark.
2. [Correct the spend totals](#correct-spend-totals) while the mark still blocks model calls. Verify
   the totals before proceeding.
3. Stop the gateway before editing its store. Copy the store to a fresh backup and remove only the
   `lost` field. Replace `<incident>` with a name for this incident.

   ```bash
   ssh root@geoffcloud 'cd /var/lib/model-gateway &&
     systemctl stop model-gateway &&
     cp -p --update=none-fail store.json store.json.before-clear-<incident> &&
     nix run nixpkgs#jq -- -ec "del(.lost)" store.json > store.json.new &&
     chown --reference=store.json store.json.new &&
     chmod --reference=store.json store.json.new &&
     mv -T store.json.new store.json' < /dev/null
   ```

   Expect exit zero and the backup beside the edited store. If an edit fails, check the store before
   restarting.

4. Run `ssh root@geoffcloud systemctl start model-gateway < /dev/null`. Expect `"lost": false` in
   [status](#read-the-status) and the corrected totals for the periods still in force.

### Correct spend totals

1. From [status](#read-the-status), take the current period's `start` for the route or provider you
   are correcting.
2. Send an authenticated `POST /count` with the status command's bearer header and a JSON body.
   Include the ID as `route` or `provider`, `period` as `day` or `month`, the period's `start`, and
   the corrected total as `dollars`. Expect `replacedDollars` for each correction.
3. Read status again and verify both the route and provider totals. Each correction updates one
   counter.

## Upgrade the gateway

1. When a nixie release changes the gateway you need to deploy, update the binary pin and digest in
   `nixos/packages/model-gateway.nix`. Check which gateway replies the running and target nixie
   releases accept. Before merging, take the pre-upgrade copy in
   [Roll the gateway back](#roll-the-gateway-back) and check nixie's
   [upgrade notes](https://github.com/zgeoff/nixie/blob/v0.152.0/docs/runbooks/upgrades.md) for a
   database break.
2. For a held plan, switch the host first if the new gateway works with the running nixie. That
   gives you a chance to check [status](#read-the-status) and roll the gateway back before deploying
   the new pod. If the image apply runs automatically on merge, switch as soon as the apply and host
   checks complete. Plan for a spending pause if nixie cannot read the gateway during the rollout.
3. Check gateway status and [check the nixie deploy](./nixie.md#check-a-deploy). Expect both to
   answer before you resume work.

## Roll the gateway back

Use this rollback before nixie starts a release that requires the upgraded gateway's status format
or crosses a
[declared database break](https://github.com/zgeoff/nixie/blob/v0.152.0/docs/runbooks/upgrades.md#past-a-declared-break).
After that boundary, fix the gateway forward. Restoring the store puts the spend and sandbox counts
back to the time of the copy.

1. Before switching to the new gateway, with no model work in progress, save the pre-upgrade store.
   Replace `<version>` with the release you are moving to. Expect exit zero. The copy command
   refuses to overwrite an earlier backup.

   ```bash
   ssh root@geoffcloud 'cp -p --update=none-fail /var/lib/model-gateway/store.json /var/lib/model-gateway/store.json.pre-<version>' < /dev/null
   ```

2. To roll back, revert the gateway pin and its associated module, host configuration and check
   changes. Merge that revert and wait for the
   [host switch checks](./workflows.md#check-the-host-before-a-switch). Run
   `bun run ops:switch-host -- --build-only` from clean `main`. Expect the system path before you
   stop the service.
3. Check that the backup exists, stop the gateway and keep a copy of the newer store. Restore the
   pre-upgrade copy with its owner and mode. Expect exit zero.

   ```bash
   ssh root@geoffcloud 'cd /var/lib/model-gateway &&
     test -s store.json.pre-<version> &&
     systemctl stop model-gateway &&
     cp -p --update=none-fail store.json store.json.failed-upgrade-<version> &&
     cp -p store.json.pre-<version> store.json' < /dev/null
   ```

4. Run `bun run ops:switch-host`. Expect the reverted gateway to serve [status](#read-the-status)
   with `"lost": false`. If the switch fails, check the configured binary with
   `systemctl show -P ExecStart model-gateway` before starting the service. If activation never
   began and the newer unit is still stopped, restore its saved newer store before starting it while
   you fix the switch.
5. Before resuming work, [correct the spend totals](#correct-spend-totals) for spend counted after
   the backup. Check the active daily limits and reapply any host override the reverted gateway
   cannot read.
