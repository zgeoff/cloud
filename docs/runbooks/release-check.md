# Release check

The `release check` workflow finds new atc, imp, nixie, pepys, boxxy CLI, Codex, auto-mode and
noslop releases and opens one bump pull request per dependency. The workflow lives in cloud, so
nothing in the release repositories refers to cloud. It runs on a schedule and on dispatch. Its
check job compares each dependency's newest release with the pins on `main`, and its bump job runs
only when a pin is older. The `release bump merge` workflow then merges a bump that may merge on its
own once its checks pass. A merged nixie bump changes the stack config, so the `release` job of the
`Main` workflow applies it to prod with no person involved, unless its guard holds the plan
([the prod apply job](./prod-apply.md)). The same holds for the later pull request that pins the
atc-gateway images an atc bump publishes ([The atc-gateway images](#the-atc-gateway-images)), unless
it moves only the backup image's tag. A person does the host switch and the agent image rebuild, and
each pull request's body lists the steps left after its merge. An atc major release reaches the
host's atc daemon only after the atc gateway runs that major, because the host switch refuses a skew
([Switch the host](./workflows.md#switch-the-host)). An atc release reaches a daemon's `cloud`
target only in the order that [the agent image runbook](./agent-image.md#roll-out-an-atc-release)
gives: the image first, then the daemon.

| Dependency         | Branch                             | Pins                                                                                                            |
| ------------------ | ---------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| atc                | `release-check/atc`                | the agent image, the host's atc daemon, the atc-gateway images' release                                         |
| imp                | `release-check/imp`                | imp's NixOS module and its lock with the imp-host image, the imp-base image, the Pulumi provider and its plugin |
| nixie              | `release-check/nixie`              | the nixie, nixie-web and nixie-backup images in the stack config, the contract package, the Pulumi kit          |
| pepys              | `release-check/pepys`              | the host binary in the cloud-pepys image's context                                                              |
| boxxy-cli          | `release-check/boxxy-cli`          | the boxxy CLI and its hook plug-in in the agent image                                                           |
| codex              | `release-check/codex`              | Codex in the agent image                                                                                        |
| auto-mode          | `release-check/auto-mode`          | the auto-mode tarball in the agent image                                                                        |
| noslop             | `release-check/noslop`             | noslop's package and its lock in the agent image                                                                |
| atc-gateway-images | `release-check/atc-gateway-images` | the atc-gateway and backup images in the stack config                                                           |
| cloud-images       | `release-check/cloud-images`       | the files, pepys and boxxy images in the stack config                                                           |

The `Main` workflow's `pin-atc-gateway-images` job opens the last two branches, not the release
check.

The release registry in `scripts/release/` holds one record per dependency: its repository, its tag
form, what its releases publish, and each pin's lines in the files. The bump reads each value it
writes from the release itself: the atc and boxxy CLI pins take their sums from the release's
SHA256SUMS, the nixie pins take their digests from the release notes' `## Images` list, the imp pins
take the tag's commit and the images' digests from GitHub and GHCR, and the auto-mode pin takes its
sum from the npm tarball, which it checks against npm's integrity hash and the release's version.
The imp plugin pin takes its sum from the digest that GitHub's release API lists for the plugin's
tarball. Codex releases ship no SHA256SUMS, so the Codex pin takes its sum from the digest that
GitHub's release API lists for the asset. The noslop pin holds only a version: the bump waits until
npm lists the release, and the lock it writes holds each package's integrity hash. Before it writes
anything, it checks every pin line of the dependency, so a pin at the release with another sum fails
the bump and changes no file. The bump never moves a pin back to an older release. The check finds a
dependency's newest release among the newest 30 releases of its repository. The boxxy CLI record
raises that to 300, because boxxy publishes other packages' releases beside the CLI's.

Each restore Job holds the backup image of its workload, so a bump that moves `backupImage` in the
stack config also runs `infra/cluster/write-restore-jobs.ts` on the checkout and commits the restore
Jobs it writes. CI's restore Job check fails a bump without them. The writer needs the repo's
dependencies, so each workflow that bumps a backup image runs `bun install` first. When a lock
fails, the bump puts back every file it wrote.

The nixie bump moves nixie's contract package, `@heynixie/contract`, and the Pulumi kit that
registers nixie's resources, `@heynixie/pulumi-k8s`, to the same release as the images. Then it runs
`bun install --lockfile-only` and checks that `bun.lock` resolves both packages at that release. The
scripts' nixie calls type-check against the contract package, and the Pulumi program type-checks
against the kit. So CI on the bump pull request fails when the release drops or changes a procedure
that a script calls, or an export of the kit that the Pulumi program uses. The release-age gate in
`bunfig.toml` excludes both packages, so the lock resolves them on the day nixie publishes them, and
Renovate leaves them to this bump, so neither package moves without the images.

The imp bump moves `@impz/pulumi` in `infra/package.json`, and the `version` and `sha256` lines of
`nixos/packages/impz-pulumi-plugin.nix`, to the same release. The sha256 is the digest that GitHub
lists for the release's `pulumi-resource-impz-v<version>-linux-amd64.tar.gz`. Then it runs
`bun install --lockfile-only` and checks that `bun.lock` resolves `@impz/pulumi` at that release.
The NixOS drift-check test fails when the package and the plugin differ, so Renovate leaves
`@impz/pulumi` to this bump. `@impz/client` and `@impz/testing` stay with Renovate.

The noslop bump writes the version to `ARG NOSLOP_VERSION` in the agent image's Dockerfile and to
`images/agent/noslop/package.json`, then runs `bun install --lockfile-only` in
`images/agent/noslop/` and checks that its `bun.lock` resolves `@noslop/cli` at the release. Bun
reads the `bunfig.toml` of the folder it runs in only, so that folder holds its own copy of the
release-age gate, which excludes `@noslop/cli` and keeps noslop's own dependencies behind the gate.
Renovate leaves the folder to this bump.

The pin table (`scripts/release/release-pins.json`) holds every registry pin's parts, and each bump
writes its entries beside the pins. CI's release pin check (`bun run check:release-pins`) fails a
pull request in which a pin line and the table disagree, so a pin edited by hand needs
`bun scripts/release/check-release-pins.ts --write` to update the table. The merge workflow holds a
bump that leaves the table unchanged, because only a bump opened before the table existed can do
that, and the next run rebuilds its branch.

CI's image pin check (`bun run check:image-pins`) covers the pins a person edits too. A release tag
of an image this repo publishes is never replaced, so the check fails a pull request whose release
tag resolves to another digest at the registry. An upstream tag, such as Distroless's `nonroot`,
moves when its publisher rebuilds the image, so an upstream pin passes the check as long as the
registry still serves the pinned digest. The atc-gateway packages on GHCR are private, so the check
reads them with a GitHub token that can read packages: CI hands it the workflow's token, and on a PC
it takes the token that `gh auth token` prints, which needs the `read:packages` scope
(`gh auth refresh -s read:packages`).

## The atc-gateway images

This repository builds and publishes the atc-gateway images itself, so their digests exist only
after a merge. The registry record `atc-gateway-images` holds their pins in the stack config, and
the release check never reads it. Instead, the `Main` workflow runs on each push to `main`, and a
push that changes `images/atc-gateway/versions.env`, such as a merged atc bump, publishes them:

1. The `test-atc-gateway-fixture` job builds both images at the pins, runs the fixture tests against
   them, and keeps those images.
2. Once every test job passed, the `store-images` job looks up both pinned tags on GHCR. It
   publishes when GHCR lacks either one, or when the stack config does not pin both yet, and then it
   pushes the images that the fixture job kept, each under a tag that GHCR lacks. It never builds an
   image: when the fixture job kept none, the run fails. A re-run after a release that pushed both
   tags but failed to open its pull request runs the job again, which skips both pushes. A dispatch
   or the nightly run publishes nothing.
3. As the release check app, the `pin-atc-gateway-images` job, which runs in the `release`
   environment, reads both tags' digests from GHCR and opens or updates
   `release-check/atc-gateway-images`, which pins those digests and the pin table. It starts only
   after the `store-images` job, so only after every image test passed.
4. The merge workflow merges it by the rules in
   [When a bump merges on its own](#when-a-bump-merges-on-its-own), and the `release` job of the
   `Main` workflow applies it.

Two runs can finish out of order. A run whose tags differ from those in `main`'s pin file leaves the
branch alone, and the run for the newer push pins them.

The gateway image's tag is the atc release, so its pull request takes the release check's labels. A
pull request that moves only the backup image's tag moves no release version, so it waits for a
review. Re-running the failed jobs of that push run publishes and opens the pull request too, which
repairs a run that failed after its push:

```bash
gh run rerun <run_id> --failed
```

## The files, pepys and boxxy images

The same job opens a second pull request for the images that this repository builds from its own
source. Each push run's `store-images` job pushes a new files, pepys and boxxy image under the run's
commit. The `pin-atc-gateway-images` job then compares each image's inputs, the paths in the
registry record `cloud-images`, between the commit in its pin and the run's commit. It opens or
updates `release-check/cloud-images` only for an image whose inputs differ. The merge of a pin pull
request, or a change to a doc, changes no image's inputs, so it opens none. A run of an older commit
than a pin's commit leaves that pin alone. The pull request carries the `auto-merge` label, and the
merge workflow merges it by the rules in
[When a bump merges on its own](#when-a-bump-merges-on-its-own).

## When a bump merges on its own

The bump job labels each pull request with its update type (`update:patch`, `update:minor` or
`update:major`, the largest step across its pins) and with `auto-merge` or `needs-review`. It labels
it `needs-review` when any of these holds:

- The update is major.
- The update is minor and the new release is 0.x, because a 0.x minor release is the breaking one.
  Codex's minor bumps merge on their own, because Codex releases a 0.x minor version every few days.
  Its major bumps still wait for review.
- A nixie release in the bump adds migrations (label `migrations`). nixie's migrations run forward
  only, so a revert does not undo them.

A nixie bump that changes nixie's sandbox images gets the label `sandbox-images-changed`, which
never holds the merge: the prod apply adds the release's sandbox images to impd before nixie rolls.
Delivery takes the label as its cue to pin the new images once the release reports ready, as
[Pin nixie's sandbox images](./nixie.md#pin-nixies-sandbox-images) describes.

The merge workflow runs each time the `PR` workflow finishes on a `release-check/` branch, and each
time such a pull request gets the `auto-merge` label. The label event matters when a bump run fails
after its push: the pull request loses the label, its checks can all finish before the next run puts
the label back, and no later check finishes to start a merge. A bump gets its NixOS checks only
after the merge, in the `Main` run of its push.

The workflow merges a pull request labelled `auto-merge` only when the release check app opened it
and wrote every commit on it, it changes no file outside its dependency's pins (with the lock files
and restore Jobs they write, and the pin table), and every GitHub Actions check on its head has
passed. The merge workflow's own check runs do not count: a run that the label starts puts its check
run on the head while it decides. A commit anyone else pushes to the branch therefore holds the pull
request for a person. CI's `pr / checks` check must also have passed, because it holds every check,
the agent image check and the fixtures included, and it can register its check run after the label
event. The merge uses the app's token, so the push to `main` starts its workflows.

## Review a bump

1. Read the release notes the pull request links, and every release between the pin and the bump.
2. Merge it once its checks pass. For a nixie bump, read the `Main` run it starts, and answer it if
   its guard holds the plan, as [the prod apply job](./prod-apply.md) describes.

A later release replaces the branch, the title, the body and the labels of the open pull request,
and takes its `auto-merge` label and auto-merge off before the push. A pull request that waits for
review therefore always holds the newest release.

To hold a bump that would merge on its own, label it `needs-review`. To reject a release, close its
pull request. The release check keys both on the release in the title of the branch's commit, not on
the files. When `main` changes another pin in a file the bump changes, the release check rebuilds
the branch and keeps the `needs-review` label, with no `auto-merge` beside it, and it leaves a
closed pull request closed. A later release drops the hold and opens a rejected bump again, as does
deleting its branch.

## Add a dependency

1. Add a record to the release registry. The bump reads a release by the record's source kind. Give
   each pin line a pattern that captures each part of the line in a named group, so the bump reads a
   version and writes a sum or a digest with no code of the dependency's own.
2. Run `bun scripts/release/check-release-pins.ts --write`, which adds the new pins to the pin
   table.
3. Run `bun run test`. The registry's tests fail when a pattern matches no line, or more than one,
   in the checkout's files.

## Pin a release by hand

Run the manual pin from a clean checkout of `main`. It reads the release and writes the dependency's
pins as a bump pull request would, and opens no pull request:

```bash
bun scripts/release/run-release-pin.ts <dependency> <version>
```

## Set up the app

The workflows act as a GitHub App installed on this repository, with these repository permissions:

| Permission    | Access | For                                                |
| ------------- | ------ | -------------------------------------------------- |
| Contents      | write  | push the `release-check/` branches, merge          |
| Pull requests | write  | open, edit and label the pull requests, auto-merge |
| Metadata      | read   | granted with any permission                        |

Store its client ID as the Actions secret `RELEASE_CHECK_APP_CLIENT_ID` and a private key as
`RELEASE_CHECK_APP_PRIVATE_KEY`. Store both in the `release` environment's secrets too, because the
`pin-atc-gateway-images` job of the `Main` workflow reads them there. Until both exist, the check
job still runs and reports what it found, and the bump job fails at its first step.

## Run it now

For a new nixie release, wait until nixie's Release workflow on the release commit has finished and
`npm view @heynixie/contract@<version> version` and
`npm view @heynixie/pulumi-k8s@<version> version` print the version. The release notes list the
image digests before npm has the packages, and the bump fails when npm still lacks one. A new imp
release waits the same way, until `npm view @impz/pulumi@<version> version` prints it.

```bash
gh workflow run release-check.yml --ref main
gh run list --workflow release-check.yml --limit 3
```

The run's summary lists each pin older than its newest release. A failed bump fails the job after
the other dependencies' bumps have run; its log holds the bump's refusal, such as a release whose
sums differ from the pinned ones.
