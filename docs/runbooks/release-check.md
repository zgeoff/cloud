# Operate the release check

Ask the owner to install the GitHub App before you set up the release check. Retry the check once
npm publishes the packages for the GitHub release. Keep the remote branch when you reject a release.
Before a manual merge, verify that the checks passed on the commit you reviewed. See
[Release pins](../architecture/deployment/release-pins.md) for how the bot opens and merges bumps.

## Set up the release check app

1. Installing the GitHub App gives it write access to each repository you select. Ask the owner to
   install the app on `zgeoff/cloud` with write access to **Contents** and **Pull requests** and
   read access to **Metadata**. Expect the installation to list `zgeoff/cloud` with those
   permissions.
2. If you set credentials in only one place, some jobs can fail to mint a token. In the repository's
   Actions secrets, save the app's client ID as `RELEASE_CHECK_APP_CLIENT_ID` and its private key as
   `RELEASE_CHECK_APP_PRIVATE_KEY`. Set the same pair in the `release` environment. Expect the
   release check, merge, and image pin jobs to mint tokens when they next need them. If a job cannot
   mint a token, check the installation and the job's secret scope before retrying.

## Retry after npm publishes the packages

1. A GitHub release can appear before npm serves its packages. For nixie, check both `@heynixie`
   packages below. For imp, check `@impz/pulumi`. Use the release version without the leading `v`.
   Expect each command you run to print that version.

   ```sh
   npm view @heynixie/contract@<version> version
   npm view @heynixie/pulumi-k8s@<version> version
   npm view @impz/pulumi@<version> version
   ```

2. A retry can open other pending bumps that qualify for automatic merge. Once npm returns every
   required version, run `gh workflow run release-check.yml --ref main` from the cloud checkout.
   Expect the bump job to report the pull request for the pending release. If the job pushed the
   branch but failed to open the pull request, fix the failure and dispatch again with the branch in
   place.

## Hold or reject a bump

1. The bot can merge a passing bump while you review it. To postpone the decision, add
   `needs-review` to the pull request before checks pass. Expect the pull request to stay open with
   that label. Recheck the label when the bot proposes a later release.
2. If you delete the remote branch, the bot can propose the same release again. With the owner's
   approval, close the pull request at the current head. Keep its `release-check/` branch on GitHub.
   Expect the pull request to stay closed on the next check for the same release.

## Review a bump

1. A bump can include migrations from intervening releases. Read the notes for each release through
   the target version. For changes to the stack,
   [preview the change](./prod-apply.md#preview-a-change-before-merging). Before merging a nixie
   bump with migrations, [back up nixie](./nixie.md#back-up-now) and record the sequence from
   `backup.set_published`. Expect the stack preview to match the intended changes and any required
   backup to be published before you ask for merge approval.
2. Merging changes what production can deploy. Record the reviewed head SHA and verify that its
   checks passed. With the owner's merge approval, run
   `gh pr merge <pull_request> --squash --match-head-commit <reviewed_commit>`. Expect GitHub to
   merge only the reviewed head. If the head changed, review the new commit and verify its checks
   before retrying.
