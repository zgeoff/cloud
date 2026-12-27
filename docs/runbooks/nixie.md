# Operate Nixie

Use this checkout only for an installation that already runs v2. Pulumi checks the UID of
`nixie-data` against `NIXIE_IMPORTED_CLAIM_UID` before rollout. If the claim is missing or the UID
differs, stop and establish which volume holds the imported store. Never substitute an empty claim.

## Recover v2

1. Get the owner's approval for the restore point and outage. Stop writes and scheduled backups and
   wait for active Jobs to finish. Keep the retained v1 claim and repositories untouched.
2. Follow the
   [v2 backup and restore runbook](https://github.com/zgeoff/nixie/blob/v0.185.0/docs/runbooks/backup-and-restore.md)
   with the matching v2 root key and the v2 data and key repositories. Rehearse on separate storage
   before replacing the v2 store. Keep the rehearsal isolated from production impd.
3. The restored store starts held. Check the restore point, files and pending work before resuming.

## Roll back to v1

1. Get the owner's approval for the outage and the loss of access to changes since import. Stop v2
   writes and scheduled backups. Wait for active Jobs to finish. Keep `nixie-data`, the v2 root key
   and both v2 repositories intact.
2. Use the
   [stopped v1 checkout](https://github.com/zgeoff/cloud/tree/cbeccf4ee8d9d20353c1d5ac4ba0b6f03e1eba98).
   [Preview the change](./prod-apply.md#preview-a-change-before-merging) and review the plan with
   the owner. Stop if it would delete or replace either claim, a backup store or recovery
   credentials. After the approved rollback, verify that both v1 workloads have zero replicas,
   backups are suspended and no backup Job is running.
3. Prefer the retained `data-nixie-0` claim. Both versions use the Secret name `nixie-backup`.
   Verify the v1 restore ConfigMaps and repository destinations without printing credentials. If the
   claim needs recovery, use the
   [pinned restore procedure](https://github.com/zgeoff/cloud/blob/cbeccf4ee8d9d20353c1d5ac4ba0b6f03e1eba98/docs/runbooks/nixie.md#restore-from-a-backup)
   with that checkout's Job, original deployment key and v1 repositories only.
4. Verify the recovered store before previewing the
   [online v1 revision](https://github.com/zgeoff/cloud/tree/8fc49ed0b66872799af4441b481806cd990ea2ec).
   Keep v2 stopped. Resume v1 only after the owner reviews the plan and approves resuming writes.

## Set up the commands

1. Turn off tracing in Bash and run these helpers from the cloud checkout. Pass credential values
   through stdin or the environment because SSH logs remote command lines. After deploy, expect
   `nixie_kube get namespace nixie` to find the namespace. Once impd is available, expect
   `host_imp tokens list < /dev/null` to list the broker tokens.

   ```bash
   nixie_kube() { ssh root@geoffcloud-ovh k3s kubectl -n nixie "$@"; }
   host_imp() { ssh root@geoffcloud-ovh podman exec -i imp-host impz "$@"; }
   ```

## Add nixie's model secrets to impd

1. If the profile's broker secret or gateway route is missing, the rollout can fail. Use the target
   release's `buildHostHeldName` in nixie to derive the secret name from the profile ID, auth header
   and upstream hostname. Use `nixie-model-credential` in the `cloud-deploy` vault for Anthropic and
   `nixie-openrouter-credential` in the `cloud` vault for OpenRouter. For a plan route, stage its
   [gateway route key](model-gateway.md#add-the-chatgpt-plan-route) first. For a bearer credential,
   use the profile hostname and the gateway model URL.

   ```bash
   (
     set -o pipefail
     op read --no-newline 'op://<vault>/<item>/credential' |
       host_imp secrets add '<secret_name>' --kind static --hosts '<profile_host>' \
         --header authorization --scheme bearer --upstream '<gateway_model_url>'
   )
   ```

   Run `host_imp secrets list < /dev/null` and expect to see the name, host and upstream. See
   [Model spend](../architecture/compute/model-spend.md).

2. Keep existing secret names in `grantable` in `infra/impd/build-impd-token-specs.ts` because
   removing them can break running sandboxes. For an existing token, land and apply the grant
   changes separately before deploying the profile. Check `host_imp tokens list < /dev/null` for the
   old and new names under `nixie`. If the grant update fails, keep the profile out of production
   and check the secret names and bindings before retrying. For a first deploy,
   [check the token](#check-the-impd-token) once all its secrets exist.

## Check the impd token

Check that the `nixie` token in impd can grant the secrets its sandboxes need. Restore the matching
`NIXIE_IMPD_TOKEN` through the deployment vault. Keep the encrypted v1 secrets for rollback.

## Deploy or upgrade

1. If a release might migrate data,
   [hold the bump](../architecture/deployment/release-pins.md#pull-requests-and-merge-checks) and
   verify a fresh backup using the [v2 procedure](#recover-v2). A Git revert cannot undo a
   migration.
2. Check the release images and Pulumi kit together. After merge, read the
   [production apply run](prod-apply.md#read-a-run) and [check the deploy](#check-a-deploy).

## Check a deploy

Before the verification token expires, run `bun run ops:store-nixie-verify-kubeconfig` with
`kubectl`, Kubernetes API access, read access to `cloud`, and read and write access to `nixie`.
Check for a new `nixie-prod-kubeconfig` in `nixie`. The command prints when the requested 90-day
token expires.

1. If the deploy check fails, read the doctor result in the release job before you retry. The check
   can fail after the `deployed/prod` tag moves. [Load the helpers](#set-up-the-commands) and run
   `nixie_kube exec nixie-0 -c nixie -- nixie health`. Expect exit 0 and status `ready`.
