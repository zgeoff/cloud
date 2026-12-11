# Guest images

A guest boots from an image that impd holds on the cloud host. The host can move the `agent` alias after a fresh guest passes its check. NixOS imports the preview base image under the name that the preview service uses. Pulumi stages sandbox images before deploying a new nixie server image.

```mermaid
flowchart LR
    Main["Commit on main"] --> Build["Host build and guest check"] -->|if aliases supported| Agent["impd · agent alias"]
    NixOS["NixOS registry pin"] --> Import["Preview image service"] --> Preview["impd · pv-base"]
    Release["Incoming nixie server image"] --> Job["Sandbox image Job"] --> Sandbox["impd · sandbox image names"]
    Job -->|success| Roll["nixie rollout"]
```

An alias is a boot name that impd can move between images. A pin protects an image from eviction. A registry digest fixes the contents a registry reference pulls.

[Release pins](release-pins.md) covers how the source versions change. [Coding sessions](../compute/coding-sessions.md) and [preview lifecycle](../compute/preview-lifecycle.md) pick up at guest creation.

## Agent build and promotion

The build service waits for the owner to stage its manage token. The timer selects the latest commit on `main` that changed the agent image's build context. The builder requires a commit from the fetched `origin/main` and unused names for both the image and its check guest. It takes the recipe and check for `agent-<short sha>` from the same commit archive. CI tests a Docker build and publishes it on eligible pushes to `main`. The host builds its own copy and checks it with a disposable imp, where it can catch guest boot failures, tools that fail on the host CPU and credentials baked into the guest.

Pin the passing image before moving `agent` so a new atc guest boots a checked image that impd will keep. The builder runs retention after the alias step completes without error. By default, the builder removes the candidate when the check returns failure. The owner can keep it for diagnosis with `--keep`. A build call can time out before impd finishes, and the timer skips an existing unpinned candidate. The host's atc target follows the alias on new boots without a host switch.

The builder keeps the passing image pinned when impd lacks `imageAliases`, so the timer can promote it later without rebuilding. A failed feature query or refused alias move fails promotion. The timer suppresses retries for recorded build or move failures. It leaves the attempt open when a host switch replaces imp-host during the failure, and it treats the commit as promoted once it sees that commit's image holding the alias.

## Agent image retention

Keep the image that just passed and the newest other pinned image that counts as passing. Exclude the alias destination and atc target images when choosing pins to release. Retention reads the default and recorded atc configs for its own home, additional configs in `AGENT_IMAGE_TARGET_CONFIGS`, and literal agent image settings in the host's NixOS config in the checkout and at the fetched `deployed/host` tag. The tag can still name an older image that the running host needs. If a required read fails before an unpin, retention leaves the pin in place. Let impd evict unused images after retention releases their pins.

The owner's `bun run ops:switch-agent-image` command requires a concrete image already in impd and a local `targets.cloud` config. It records the config for retention and marks a previously unpinned image as pinned for the switch alone. Retention and the timer discount pins recorded as switch-only in their own home. The command pins the image before and after writing the target. If the second pin fails, the command tries to restore the config. The daemon reads the selection at startup.

Retention rereads the targets and resolves their aliases before attempting each unpin and again after success, because a switch can select the image while retention runs. It skips the unpin if a target already names the image. After an unpin it tries to restore the pin if a target now names the image or the reread fails. A refused unpin leaves the build result alone. A repair that runs out of retries fails the build command because impd can now evict an image a target may boot.

## Preview base image

The preview image service waits for impd readiness and an authenticated image list when imp-host starts. A changed NixOS reference also reruns the service. It imports the digest-pinned imp base image as `pv-base`, the name the preview service uses for new guests. The dedicated name lets the owner change impd's default `base` independently. The service skips the import when the reference matches and pins the name unless it was listed as pinned. A pin stays with the old artifact when an update moves the name.

The preview service orders its start after the import but can start when the import fails. The image record also cannot prove the disk survived a restore. The [host switch](host-switches.md) fails verification when impd reports a missing artifact disk.

## Nixie sandbox images

The Job runs the same nixie image that Pulumi is about to deploy. It reads `nixie sandbox-manifest` from that release, so the old pod can serve while impd prepares the new pod's images. The Job accepts a nonempty manifest of digest-pinned references under `ghcr.io/zgeoff/nixie-` and names with the `nixie-` prefix. Keep the Job on its own copy of the credentials, because the workload's Secret waits for the Job along with the rest of the workload. Pulumi updates the command's inputs because Kubernetes treats a Job's pod template as immutable.

The Job accepts a listed image when its digest or the digest in its stored reference matches the manifest. If a listed image uses the requested name and neither digest matches, the Job stops before importing any images. A later import can fail after earlier ones succeeded, so a retry reuses the matching images. A failed Job blocks Pulumi's nixie update. Nixie checks and adds needed images at startup and reports image readiness as a dependency. Its token permits imports of digest-pinned references and names within their respective prefixes. The owner can pin sandbox images after rollout with the same token.
