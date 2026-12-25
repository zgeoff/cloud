# Guest images

A guest boots from an image that impd holds on the cloud host. The host can move the `agent` alias
after a fresh guest passes its check. NixOS imports the preview base image under the name that the
preview service uses. Pulumi stages sandbox images before deploying a new nixie server image, and
imports stickybeak's machine image before deploying a new stickybeak server.

```mermaid
flowchart LR
    Main["Commit on main"] --> Build["Host build and guest check"] -->|if aliases supported| Agent["impd · agent alias"]
    NixOS["NixOS registry pin"] --> Import["Preview image service"] --> Preview["impd · pv-base"]
    Release["Incoming nixie server image"] --> Job["Sandbox image Job"] --> Sandbox["impd · sandbox image names"]
    Job -->|success| Roll["nixie rollout"]
    Stack["Stack config pin"] --> Machine["impd · stickybeak-machine"] --> Server["stickybeak rollout"]
```

An alias is a boot name that impd can move between images. A pin protects an image from eviction. A
registry digest fixes the contents a registry reference pulls.

See [Release pins](release-pins.md) for how source versions change. For guest creation, see
[Coding sessions](../compute/coding-sessions.md) and
[Preview lifecycle](../compute/preview-lifecycle.md).

## Agent build and promotion

The owner must stage the manage token before the build service can build. The timer selects the
latest commit on `main` that changed the agent image's build context. The builder requires a commit
from the fetched `origin/main` and unused names for both the image and its check guest. It takes the
recipe and check for `agent-<short sha>` from the same commit archive. CI tests a Docker build and
publishes it on eligible pushes to `main`. The host builds its own copy and checks it with a
disposable imp. The check can catch guest boot failures, tools that fail on the host CPU, and
credentials baked into the guest.

Pin the passing image before moving `agent` so a new atc guest boots a checked image that impd will
keep. The builder runs retention after the alias step completes without error. By default, the
builder removes the candidate if the check fails. The owner can use `--keep` to retain the candidate
for diagnosis. The timer skips an existing unpinned candidate. The host's atc target follows the
alias on new boots without a host switch.

The builder keeps the passing image pinned when impd lacks `imageAliases`, so the timer can promote
it later without rebuilding. Promotion fails if the feature query fails or impd refuses the alias
move. The timer skips retries for recorded build or alias move failures. When a build call times out
before impd finishes, as on a busy host, the timer retries the build at its next run. The third
timeout of a commit counts as a failed build. A timeout that leaves the commit's image unpinned in
impd also counts as a failed build, because no check ran on that image. If a host switch replaces
imp-host during the failure, the timer leaves the attempt open. The timer treats the commit as
promoted when the alias points to that commit's image.

## Agent image retention

Keep the image that just passed and the newest other pinned image that counts as passing. Keep pins
for the image the alias points to and for images selected by atc targets. Retention reads the
default and recorded atc configs for its own home, additional configs in
`AGENT_IMAGE_TARGET_CONFIGS`, and literal agent image settings in the host's NixOS config in the
checkout and at the fetched `deployed/host` tag. The running host may still need an older image
specified at that tag. If a required read fails before an unpin, retention leaves the pin in place.
Let impd evict unused images after retention releases their pins.

The owner runs `bun run ops:switch-agent-image` with a concrete image already in impd and a local
`targets.cloud` config. The command records the config for retention. If the image was unpinned, the
command records that the pin is only for the switch. When retention and the timer use pins to
identify passing images, they skip pins recorded as switch-only in their own home directory. The
command pins the image before and after writing the target. If the second pin fails, the command
tries to restore the config. The daemon reads the selection at startup.

Retention rereads the targets and resolves their aliases before each unpin attempt and after each
successful unpin. A switch can select the image while retention runs. Retention skips the unpin if a
target already points to the image. After an unpin, retention tries to restore the pin if a target
now points to the image or the reread fails. The build result stays the same if impd refuses the
unpin. If retention runs out of retries to restore the pin, the build command fails because impd can
evict an image a target may boot.

## Preview base image

When imp-host starts, the preview image service waits for impd to be ready and for an authenticated
image list. The service also runs when the NixOS reference changes. It imports the digest-pinned imp
base image as `pv-base`, which the preview service uses for new guests. The owner can change impd's
default `base` independently because previews use a dedicated image name. The preview image service
skips the import when the reference matches and pins the name unless the image list shows the name
is pinned. A pin stays with the old artifact when an update moves the name.

The preview service waits for the import to finish and can start even if the import fails. After a
restore, you can find the image record even if the disk is missing. The
[host switch](host-switches.md) fails verification when impd reports a missing artifact disk.

## Nixie sandbox images

The Job runs the nixie image that Pulumi is about to deploy. It reads `nixie sandbox-manifest` from
that release, so the old pod can serve while impd prepares the new pod's images. The Job accepts a
nonempty manifest of digest-pinned references under `ghcr.io/zgeoff/nixie-` and names with the
`nixie-` prefix. Give the Job its own copy of the credentials because Pulumi waits for the Job
before updating the workload, including its Secret. Pulumi updates the command's inputs because
Kubernetes treats a Job's pod template as immutable.

The Job accepts a listed image when its digest or the digest in its stored reference matches the
manifest. If a listed image uses the requested name and neither digest matches, the Job stops before
importing any images. If an import fails after earlier imports succeeded, the Job reuses the
matching images on retry. Pulumi stops the nixie update if the Job fails. Nixie checks and adds
needed images at startup and reports image readiness as a dependency. Nixie uses a token that
permits imports of digest-pinned references and names within their respective prefixes. The owner
can use the same token to pin sandbox images after rollout.

## stickybeak machine image

Each stickybeak preview boots from `stickybeak-machine`. Pulumi declares the image as an impd
resource, by the tag and digest in stack config `stickybeak.machineImage`, and pins it. A new
reference moves the name in place, so a release needs no host switch. Pulumi rolls the server out
after the import, and refuses to deploy stickybeak while stack config `impd` is off.
