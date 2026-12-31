# Release pins

Release updates reach geoff.cloud through pull requests that change pins. An upstream release can
update several inputs together, including build versions and the locks that resolve them. For
locally built images with pins in the stack, production uses the published digests from a separate
pin pull request. Merging a pin changes what the next rollout can pick up.

```mermaid
flowchart LR
    upstream["Upstream release"] --> poll["Release check"]
    poll --> bump["Release pin pull request"]
    bump --> inputs["Committed inputs and locks"]
    inputs --> build["Main image tests"]
    build --> publish["Image publisher"]
    publish -->|Images pinned in the stack| pin["Image pin pull request"]
    pin --> stack["Committed stack inputs"]
    inputs -->|Upstream image pins| stack
```

A pin names a specific input, such as a release and the checksum of its download. A digest
identifies an image manifest in the registry. A lock records what the build or install resolves from
a pinned input.

See how committed stack inputs reach production in [Pulumi applies](./pulumi-applies.md). Read
[Host switches](./host-switches.md) to see how the owner activates checked host inputs. See what imp
can boot after an image build in [Guest images](./guest-images.md).

## Upstream releases

You can pick up upstream releases without adding a cloud-specific trigger to their repositories. The
release check polls GitHub on a schedule or on dispatch. It picks the highest numeric version among
the stable releases it lists with the dependency's tag prefix. For imp, it picks among prereleases
too. If a repository publishes several packages, use a search window large enough to find the
dependency's tags. The release check stops if a version line it reads is missing or ambiguous or if
no listed version tag matches. After the release check finds a version, the writer starts each bump
from a clean tree so a failed update cannot leave edits in another dependency's PR.

Look up the inputs to update for each dependency and the sources of their values in the
[release registry](../../../scripts/release/release-registry.ts). Use the checksum for the exact
asset the build downloads and the digest for the exact image it pulls. The writer rejects missing
values and keeps a pin if its reported version is newer. For a versioned pin at the target, the
writer rejects a different checksum or digest. If a GitHub release appears before npm serves that
version, the npm reader fails the current bump. A later poll can retry the bump.

## Pins and locks

Keep inputs that must agree in the same bump. Update the imp host image with the NixOS module locked
to the release commit. Update the imp Pulumi package with the plugin that runs the host's drift
check. If the package and plugin disagree, the release check reports the older version so a bump can
bring both to the same release. Update the Nixie Pulumi kit with the Nixie images. Leave those
package updates to the release check so a separate Renovate bump cannot split the pairings. In the
agent image, update the noslop package version and `NOSLOP_VERSION` together, the boxxy CLI package
version and `BOXXY_CLI_VERSION` together, and the stickybeak CLI package version and
`STICKYBEAK_CLI_VERSION` together, because the build checks that the version in each package
manifest matches its argument.

The bump writer refuses a missing or ambiguous pin line before it writes the plan. The writer
derives the checked-in pin table from the build and deployment inputs. Use `check:release-pins`
(`scripts/release/check-release-pins.ts`) to compare registered values with the table offline. The
writer checks updated Nix locks against the full release commit and updated Bun locks against the
requested package versions. Run Bun in the lock's own project to use the release-age policy that
lets named packages update on release day. The writer regenerates the restore Jobs when their backup
image pin changes so they use the image selected by the stack. When a lock step returns an error,
the writer restores the edited pins, the pin table and the registered lock files.

Update the stickybeak server, the machine image its previews boot from and the CLI in the agent
image together, because they ship from one release. When the release reaches GitHub before npm
serves the CLI, the whole bump fails until a later poll.

Update the Pepys host binary, the deployment's `@pepys/*` packages and its Bun lock together so the
cloud image builds from one Pepys release.

## Published images

In `Main`, only push runs publish images and open image pin PRs. Pass the build from the image tests
to the publisher so every new tag uses the tested build. When a tag already exists, the publisher
returns its registry digest. It pushes under that tag only when the registry reports the tag
missing, and stops when it cannot tell. For image pins read by `check:image-pins`, tags in the
owner's GHCR namespace must resolve to their pinned digests. For other namespaces and registries,
the check asks whether the pinned digest is still served, because upstream tags can move.

The atc gateway has separate build and deployment pins. The publisher uses the build tags
`GATEWAY_IMAGE_TAG` and `BACKUP_IMAGE_TAG` to choose what to publish. When both registry lookups
return a definite result, the workflow runs both publish steps if a tag is missing from the registry
or stack. A rerun can recover after a failed PR step. The pin job requires both registry digests and
skips the bump if the build tags on `main` differ. The pin job leaves a backup-only revision for
review because the gateway release version stays the same.

The publisher tags files and boxxy with the full build commit and Pepys with the release version and
a short commit. When an image's pinned commit on `main` is an ancestor of the run's commit, the pin
job compares the image's declared build inputs between the two commits. Keep that list up to date
with the build so the job can update the pin when those inputs change. When the job can resolve the
pinned commit, it keeps the pin if the run's commit does not descend from that commit, so replaying
an older run leaves a newer pin in place. If the pinned commit cannot be resolved, the job treats
the inputs as changed and requires a stored reference for that image.

After a pin PR merges for the files, Pepys and boxxy images, the push run skips the image build and
every slow test but the `always` ones, because the run that built the images tested them. The push
run skips this work only when the pins are the whole change since the last passed push run. On such
a push, the `release` job checks the pins against the registry before it applies them. A new pin of
any other image runs the tests that its files select.

## Pull requests and merge checks

The release check app owns one `release-check/` branch per dependency or image group. It builds the
bump on current `main` and pushes with a lease, so a concurrent update since it read the remote head
stops the push. It removes `auto-merge` and disables any GitHub auto-merge request before replacing
an open PR's head. The owner can hold a bump with `needs-review` or reject it by closing the PR at
the branch's current head. For the same bump, the app keeps the hold or a rejection at the branch
head even if the base changes the diff.

The app sets the version label from the largest version increase across the pins that advance. Patch
and minor bumps can merge on green checks. Major bumps require review, as do pre-1.0 minor bumps by
default. A dependency can opt in to automatic merges for pre-1.0 minor bumps, as Codex, Pepys and
stickybeak do, and for major bumps, as stickybeak does because a bad release breaks only previews.

imp opts in to automatic merges for every release, majors and prereleases included, because the
[host switch](./host-switches.md#the-checks-and-the-rollback) can roll back a release that fails the
checks after the switch.

The bot merges stable Nixie releases on green checks, including major releases and 0.x minor
releases. The apply [backs nixie up](../../runbooks/nixie.md#deploy-or-upgrade) before it changes
nixie's image. The bot adds the `migrations` label when the target release lists database
migrations. The bot checks only that release, so the label leaves out migrations from skipped
versions. The app keeps the version-based decision when only sandbox images change.

The app adds `auto-merge` by default for the files, Pepys and boxxy image group because the group
pins a tested build by commit.

The merge job requires a same-repository PR opened by the app and checks commit authors against its
bot identity. It requires `auto-merge`, holds for `needs-review`, and accepts changes only to the
dependency's registered pin targets and their associated files, including an updated pin table. The
job waits for `pr / checks` to succeed and for the other reported check runs, apart from its own
merge check, to finish with passing conclusions. When a check has several finished runs, the job
counts only the latest. It asks GitHub to squash only the head it checked, so a new push needs its
own decision. For host pins, the `Host` workflow runs the NixOS checks before it switches the host.
