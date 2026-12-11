# The GHCR pull token

Rotate the token before it expires so k3s can keep pulling private images from GitHub Container Registry (GHCR). Update both vault copies and apply the pull Secrets before you test the new token. Check a fresh pull before you revoke the old token because a running pod may use a cached image. To verify the current token, run the pull check on its own.

## Rotate the token

1. From a clean checkout of `deployed/prod`, run the first drift check in the [manual production apply](./workflows.md#apply-by-hand). Record the revision and the zero-change result before you edit either vault item.
2. In [GitHub's personal access token settings](https://github.com/settings/tokens), create a classic token for the GitHub account in the `ghcr-pull` item's `username` field. Set an expiry date and grant only `read:packages`. Keep the old token active.
3. In 1Password, replace the `credential` field in the `ghcr-pull` item in both `cloud` and `cloud-deploy`. You use `cloud` for manual applies, and the release job uses `cloud-deploy`. Record the expiry date in both items. Keep the token off the command line.
4. From clean, current `main`, run the preview from the manual apply procedure. Proceed only if Pulumi plans in-place updates to the `ghcr-pull` Secrets and zero other changes.
5. Apply the updates using the manual procedure. Record a zero-change drift check from the applied revision, then advance `deployed/prod` to that revision.
6. [Check a pull](#check-a-pull). Keep the old token active if the check fails.
7. GitHub refuses requests that use a revoked token. After the check succeeds, revoke the old token.

See [Production Pulumi applies](../architecture/deployment/pulumi-applies.md) for how the apply and drift checks fit together.

## Check a pull

1. Start a test pod in `atc` using the pull Secret. Replace `<backup_image_reference>` with the full `atcGateway.backupImage` value from `infra/Pulumi.prod.yaml` at the deployed revision. Send the command on SSH's standard input to preserve the JSON quotes.

   ```bash
   ssh root@geoffcloud bash -s <<'PULL_CHECK'
   k3s kubectl -n atc run ghcr-pull-check --restart=Never \
     --image='<backup_image_reference>' --image-pull-policy=Always \
     --overrides='{"apiVersion":"v1","spec":{"imagePullSecrets":[{"name":"ghcr-pull"}]}}' \
     --command -- restic version
   PULL_CHECK
   ```

   Expect `pod/ghcr-pull-check created`. The `Always` policy makes the runtime contact GHCR even if it can reuse cached layers.

2. Check the pod's status.

   ```bash
   ssh root@geoffcloud k3s kubectl -n atc get pod ghcr-pull-check
   ```

   Expect `Completed`. If the pod reports a pull error, use `ssh root@geoffcloud k3s kubectl -n atc describe pod ghcr-pull-check` to read the events. Fix the reported problem and repeat the check after removing the test pod.

3. Remove the test pod. Expect Kubernetes to report that it deleted `ghcr-pull-check`.

   ```bash
   ssh root@geoffcloud k3s kubectl -n atc delete pod ghcr-pull-check
   ```
