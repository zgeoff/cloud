# Release pins

geoff.cloud takes release updates through pin pull requests. An upstream release can move several
inputs together, including the versions that a build reads and the locks that resolve those
versions. For locally built images pinned in the stack, a separate pull request selects the
published digests production will use. Merging a pin changes what the next rollout can pick up.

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
identifies an image manifest in the registry. A lock records what the build or install resolves
from a pinned input.

[Pulumi applies](./pulumi-applies.md) covers how committed stack inputs reach production.
[Host switches](./host-switches.md) covers how the owner activates checked host inputs.
[Guest images](./guest-images.md) covers what imp can boot after an image build.

## Upstream releases

The release check polls GitHub on a schedule or on dispatch, so upstream repositories need no
cloud-specific trigger. It picks the highest numeric version among the stable releases it lists
with the dependency's tag prefix. A dependency in a repository that publishes several packages
needs a large enough search window to find its own tags. The release check stops if a version
line it reads is missing or ambiguous or if no listed version tag matches. Once discovery
succeeds, the writer starts each bump from a clean tree so a failed update cannot leave edits
in another dependency's PR.

The release registry ties each dependency to the inputs it updates and to the source of their
values. Use the checksum for the exact asset the build downloads and the digest for the exact
image it pulls. The writer refuses missing values and keeps a pin if its reported version is newer.
For a versioned pin at the target, the writer rejects a different checksum or digest. A GitHub
release can appear before npm serves that version, so the npm reader fails the current bump and
a later poll can retry it.

## Pins and locks

Keep inputs that must agree in the same bump. The imp host image moves with the NixOS module
locked to the release commit. The imp Pulumi package moves with the plugin that runs the host's
drift check. That pair is a repair case: the release check reports the older version when the
package and plugin disagree, so a bump can bring both to the same release. The Nixie bump covers
the contract, Pulumi kit and images so callers can follow the deployed release. Leave those
package updates to the release check so a separate Renovate bump cannot split the pairings. For the
agent image, the noslop package version and `NOSLOP_VERSION` move together because the build checks
that the version in the package manifest matches the argument.

The bump writer refuses a missing or ambiguous pin line before it writes the plan. It derives
the checked-in pin table from the build and deployment inputs, so `check:release-pins` compares
registered values with the table offline. The writer checks updated Nix locks against the full
release commit and updated Bun locks against the requested package versions.
Run Bun in the lock's own project so it picks up the release-age policy that lets named packages
move on release day. The writer regenerates the restore Jobs when their backup image pin moves
so they use the image selected by the stack. When a lock step returns an error, the writer
restores the edited pins, the pin table and the registered lock files.

The Pepys release bump updates the host binary pin. Update the deployment's `@pepys/*` packages
and its Bun lock by hand alongside a new binary pin so the cloud image builds from one Pepys release.

## Published images

In `Main`, only push runs publish images and open image pin PRs. Keep the handoff from the
image tests so every new tag uses the tested build. When a tag already exists, the
publisher returns its registry digest. It pushes under that tag only when the registry reports
the tag missing, and stops when it cannot tell. For image pins read by `check:image-pins`, tags
in the owner's GHCR namespace must resolve to their pinned digests. For other namespaces
and registries, the check asks whether the pinned digest is still served, because upstream tags
can move.

The atc gateway has separate build and deployment pins. The build tags `GATEWAY_IMAGE_TAG`
and `BACKUP_IMAGE_TAG` select what to publish. With both registry lookups conclusive, a tag missing
from the registry or stack triggers both publish steps, so a rerun can recover after a failed PR
step. The pin job requires both registry digests and skips the bump if `main` already names
different build tags. A backup-only revision waits for review because it moves no gateway release
version.

The publisher tags files and boxxy with the full build commit and Pepys with the release version
and a short commit. When an image's pinned commit on `main` is an ancestor of the run's commit,
the pin job compares the image's declared build inputs between the two commits. Keep that list
in step with the build so changes to those inputs can move the pin.
The job keeps a pin whose known commit the run does not descend from, so replaying an older run
leaves a newer pin in place. If the pinned commit cannot be resolved, the job treats the inputs as
changed and requires a stored reference for that image.

## Pull requests and merge checks

The release check app owns one `release-check/` branch per dependency or image group. It builds
the bump on current `main` and pushes with a lease, so a concurrent update since it read the
remote head stops the push. It removes `auto-merge` and disables any GitHub auto-merge request
before replacing an open PR's head. The owner can hold a bump with `needs-review` or reject it by
closing the PR at the branch's current head. For the same bump, the app keeps the hold or a
rejection at the branch head even if the base changes the diff.

The version label follows the largest step across the pins that advance. Patch and minor
bumps can merge on green checks. Major bumps and, by default, pre-1.0 minor bumps need review.
A dependency can opt in to automatic merges for pre-1.0 minor bumps, as Codex does. For Nixie, the
bot expects an explicit statement of no migrations in the target and listed intervening releases.
Missing migration information holds the PR, and the reader refuses the bump if it cannot
find the oldest pinned release in its search window. A change to sandbox images alone leaves
the version-based decision in place. The files, Pepys and boxxy image group starts with
`auto-merge` because the group pins a tested build by commit.

The merge job requires a same-repository PR opened by the app and checks commit authors against
its bot identity. It requires `auto-merge`, holds for `needs-review`, and accepts changes only to
the dependency's registered pin targets and their associated files, including an updated pin
table. The job waits for `pr / checks` to succeed and for the other reported check runs, apart from
its own merge check, to finish with passing conclusions. It asks GitHub to squash only the head it
checked, so a new push needs its own decision. For host pins, the NixOS checks that the owner
needs to switch the host run separately from this PR decision.
