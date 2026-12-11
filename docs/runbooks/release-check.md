# Release changes in cloud

To update an upstream dependency before the next scheduled run, dispatch the release check.
Review the bump before you merge, or hold or reject a release that needs more work. For Pepys,
update the packages in the same pull request as the host binary pin, then verify the deployed image
and its consumers. See [Release pins](../architecture/deployment/release-pins.md) for how cloud
builds, pins and merges releases.

## Set up the release check app

1. Install the GitHub App on `zgeoff/cloud`. In its repository permissions, confirm write access to
   **Contents** and **Pull requests**, and read access to **Metadata**.
2. In the repository's Actions secrets, save the app's client ID as `RELEASE_CHECK_APP_CLIENT_ID`
   and its private key as `RELEASE_CHECK_APP_PRIVATE_KEY`. The release check and release bump merge
   workflows use these secrets to mint their tokens.
3. Save the same two secrets in the `release` environment. On a `Main` push run that pins an image,
   check that `pin-atc-gateway-images` mints the app token. When the release check finds a bump,
   check that the bump job mints its token too.

## Run the release check

1. Check npm only for Nixie and imp. Use the version number without the leading `v` in place of
   `<version>`. For Nixie, run both `@heynixie` commands. For imp, run the `@impz` command. Rerun
   the commands until each prints the version.

   ```sh
   npm view @heynixie/contract@<version> version
   npm view @heynixie/pulumi-k8s@<version> version
   npm view @impz/pulumi@<version> version
   ```

2. Dispatch the release check on `main` and open the new run. Check the run summary for the intended
   bump. Check the bump job for the pull request.

   ```sh
   gh workflow run release-check.yml --ref main
   gh run list --workflow release-check.yml --branch main --event workflow_dispatch
   ```

3. If the bump job failed while a package was still publishing, wait until npm serves the version
   and dispatch again. Expect the new run to open or update the pull request for the pending bump.

## When a bump merges on its own

If a bump with green checks stays open, read the
[merge checks](../architecture/deployment/release-pins.md#pull-requests-and-merge-checks). To pause
a bump before it merges, [hold it for review](#hold-or-reject-a-bump).

## Hold or reject a bump

1. To hold the current release for review, add `needs-review` to its pull request. Check that the
   label is present. The merge workflow honours the hold even if `auto-merge` is still present. The
   release check keeps the hold when it rebuilds the same bump.
2. To reject the current release, close the pull request from its `release-check/` branch.
   Keep the branch on GitHub so the next run can recognise the rejection.
3. When a later release appears, check the pull request and its labels again. The release check can
   clear the hold or open another pull request for the new release. To clear a rejection, you can
   also delete the branch.

## Review a bump

1. Read the linked release notes and the notes for each intervening release. For a bump that updates
   the stack, [preview the change before merging](./prod-apply.md#preview-a-change-before-merging).
   For a Nixie migration, follow the backup steps in
   [Deploy or upgrade](./nixie.md#deploy-or-upgrade) before merging. For Pepys, follow
   [Bump the Pepys release](#bump-the-pepys-release).
2. Check that the head commit pins the release you reviewed and that the checks passed on that
   commit. When you merge by hand, pass `--match-head-commit <reviewed_commit>` to `gh pr merge`
   so GitHub refuses the merge if the head commit has changed.
3. After the pull request merges, follow its rollout steps. If the bump changed stack pins,
   [check the production apply](./prod-apply.md#read-a-run). If the bump changed atc gateway build
   pins, [check the gateway image rollout](#the-atc-gateway-images).

## The atc-gateway images

1. After the atc build pin merges, open the `Main` push run for the merge. Check `store-images`
   for the published gateway and backup images. If publishing or opening the pull request failed,
   fix the cause and rerun the failed jobs of that push run.

   ```sh
   gh run rerun <run_id> --failed
   ```

2. Open the pull request from `release-check/atc-gateway-images`. Check that the pull request pins
   the intended gateway and backup images. If you need to merge it by hand, follow
   [Review a bump](#review-a-bump).
3. After the image pin merges,
   [check the production apply](./prod-apply.md#the-images-an-apply-ships). Check the running
   gateway before you switch the host to the new daemon. Follow
   [the atc rollout](./agent-image.md#roll-out-an-atc-release).

## Pin a release by hand

1. From the root of a clean contributor branch based on current `main`, run the pin command. Expect
   updates to the registered pins, their lock files and the pin table as needed.

   ```sh
   bun scripts/release/run-release-pin.ts <dependency> <version>
   ```

2. If you also edit registered pins by hand, run `bun scripts/release/check-release-pins.ts --write`
   from the repo root. Expect the pin table to match the edited pins. Review the full diff before
   you open a pull request.

## Add a dependency to the release check

1. Add a record in the release registry under `scripts/release/`. Use the release's source and match
   each checked-in pin line with named groups for the parts you need to read or update.
2. From the repo root, run `bun scripts/release/check-release-pins.ts --write`. Expect an entry for
   each new pin in the pin table.
3. Run `bun run test`. Expect the registry tests to pass against the pins in your checkout.

## Bump the Pepys release

1. If the release check opened a Pepys bump, [hold it for review](#hold-or-reject-a-bump) and bring
   its pin commit onto your contributor branch. Otherwise,
   [pin Pepys by hand](#pin-a-release-by-hand). Check that your diff pins the intended host binary
   release and checksum.
2. In the same pull request, set each `@pepys/*` version in `deploy/pepys/package.json` to match the
   host release. Check the `@pepys/*` peer dependency ranges of the pinned `@boxxy/pepys` plug-in.
   If a range excludes the target version, choose a plug-in release that accepts that version.
3. Refresh the lock in `deploy/pepys` and check the deployment from the repo root. Expect the new
   package versions in the lock file. Expect the deployment check to pass.

   ```sh
   (cd deploy/pepys && bun install)
   bun run check:pepys-deployment
   ```

4. After the bump passes review and merges, open its `Main` push run. Expect `store-images` to
   publish `cloud-pepys` and `pin-atc-gateway-images` to open or update the pull request from
   `release-check/cloud-images`. Check that the pull request pins the new Pepys digest in
   `infra/Pulumi.prod.yaml`.
5. After the image pin merges,
   [check the production apply](./prod-apply.md#the-images-an-apply-ships). Wait for the host and
   ingest to roll out, then check that both use the image reference from the applied pin.

   ```sh
   bun run ops:host -- 'k3s kubectl -n pepys rollout status statefulset/pepys-host --timeout=300s'
   bun run ops:host -- 'k3s kubectl -n pepys rollout status deployment/pepys-ingest --timeout=300s'
   bun run ops:host -- 'k3s kubectl -n pepys get statefulset/pepys-host deployment/pepys-ingest -o "custom-columns=NAME:.metadata.name,IMAGES:.spec.template.spec.containers[*].image"'
   ```

6. Read the new host's startup log. Expect each consumer to report `swapped` or
   `no swap, the version is current` after it catches up with the fact log. If the host keeps
   restarting with fact log errors, check `deployment/pepys-s2`.

   ```sh
   bun run ops:host -- 'k3s kubectl -n pepys logs pepys-host-0 -c host'
   ```

7. [Trace a fresh model turn to Pepys](./pepys-telemetry.md#trace-a-session-to-pepys). Expect the
   query to return the turn's model request. If the query stays empty, follow
   [Diagnose an empty query](./pepys-telemetry.md#diagnose-an-empty-query).
