# The agent image

The agent image is the imp image an agent session runs on: imp's base image plus the tools a session
uses. Each tool is at a pinned version that the build verifies before it installs it, as
[what the image holds](#what-the-image-holds) explains for each kind of download. It holds the
tools, with the few wrapper scripts and boot services they need, and no session's configuration,
login state or secret, because atc sets each session up at launch with its grants, placeholder
variables and config. The image is built on impd's host from a commit of this repo and named after
that commit, so a new build never overwrites an earlier commit's image, which stays on the host for
a rollback. [The atc gateway](./atc-gateway.md) covers the daemons whose sessions run on it.

## What the image holds

The Dockerfile pins every input. The base image is pinned by digest, and every download other than
an Ubuntu package or one of noslop's npm packages carries a checksum taken from its publisher's
signed or attested release. noslop's packages install from a `bun.lock`, and Bun checks each one
against the sha512 that the lock took from the npm registry; the build checks no signature or
attestation for them. Google publishes no checksum for Chrome for Testing, so its checksum is taken
after the download matches the MD5 that Google's storage lists for it. When a connection for the
Chrome download stays under the speed floor that the Chrome step of the Dockerfile in
`images/agent/` sets with `--speed-limit` and `--speed-time`, the build step opens a new one that
goes on from the last byte, so a slow build network still finishes the download. apt resolves the
Ubuntu packages and their dependencies against Ubuntu's snapshot archive at a fixed moment, so a
build installs the same versions after Ubuntu replaces one in its live archive. apt checks each
package against the archive's signed index, as it does on any Ubuntu host. apt fetches each package
file from the live archive when it still holds that version, and from the snapshot archive
otherwise. The build step fetches again after a wait when either archive returns an error, because
apt does not retry an HTTP error by itself.

The tools are the coding agents, atc, boxxy's CLI with its hook plug-in, auto-mode with its mod, the
noslop reviewer, GitHub's CLI, the language toolchains, 1Password's CLI, gitleaks, the shell and
workflow linters, and Chrome for a repo's browser lanes. Chrome refuses to start as root without
`--no-sandbox`, and a session runs as root, so `BUN_CHROME_PATH` points to a script that adds the
flag for root. Claude Code is installed with its own updates turned off, so a session runs the
version the image pins.

The build runs no tool, because a tool can write state the first time it runs: a version check alone
can create a tool's config directory. That keeps the image free of anything a session could inherit
from another. The one exception is Bun, which installs noslop's npm packages from the `bun.lock` in
`images/agent/noslop/` with no lifecycle scripts, and keeps its download cache in a folder that the
same build step removes. A Bun bundle runs on the Bun that the image's `bun` shim picks from the
nearest `.bun-version`, so the `noslop` command runs the bundle on the image's default Bun instead.

Two boot services adapt a small imp to the tools. One sets the kernel's memory overcommit, so a tool
whose allocator reserves large buffers can start. The other creates a swapfile when the imp first
boots, so a command that needs more memory than the imp holds pages out and slows down instead of
stopping the imp. It sizes the swapfile from the free space on the imp's disk, so a small disk keeps
room for the session's checkout.

## Build and check

impd builds every image that sessions run on. CI builds the image with Docker only to check it, and
that copy runs nowhere. The build script sends a `git archive` of a commit on `main` to the imp
host, and impd builds it into an image named after that commit. The script then checks the new image
in a fresh imp and removes it when the check fails. An operator can tell the script to keep a failed
image, and otherwise the host holds only images that passed.

A timer on the host runs that script for the newest commit on `main` that changes the image, when
impd holds no image named after that commit, so a merged pin gets built without anyone starting it.
The timer fetches the public repository with no credential. Its impd token can manage every imp,
grant and image on the host, so it stays in a root-only file on the host and never reaches the
public repository's CI. When a build fails, its commit is recorded, and the timer skips that commit
until an operator clears the record, so a broken commit is not built again at every run
([the agent image runbook](../../runbooks/agent-image.md#the-hosts-build)).

The check runs the same way in CI against a Docker build of the image, and on the host against a
live imp. It compares each tool's version with its pin, checks that no login state exists and that
no environment variable looks like a credential, and runs gitleaks over the whole filesystem with a
narrow allowlist for files that upstream packages ship. A secret in the image therefore fails the
build before any session can run on it.

## Pins and the atc release

The [release check](../../runbooks/release-check.md) opens the bump pull requests that move the
image's pins to new releases: atc, together with the host's daemon and the gateway images, the imp
base image, boxxy's CLI with its hook plug-in, noslop, and auto-mode, the CLI and mod that gateway
sessions load. atc's own release has no reference to this repo. The bump for a later release
replaces the earlier bump's branch and turns its auto-merge off first, so a newer pin always waits
for its own checks, and a pin never moves backwards. Every other pin change is an ordinary reviewed
PR.

## How a daemon uses the image

An atc daemon's config, which lives outside this repo, sets the image of its imp execution target.
On the machine that runs the daemon, the image switch script copies the daemon's config aside, then
rewrites that one target's image in it. It also points the target's session hooks at the atc inside
the image, so the daemon never uploads its own binary into a fresh imp. A daemon reads its targets
only at start, so a switch takes effect at the daemon's next restart. The script never restarts the
daemon itself. A switch changes new imps only; an imp keeps the image it was created from
([the agent image runbook](../../runbooks/agent-image.md)).

The atc daemon on geoffcloud names the image `agent`, so its sessions follow the alias that the
host's build moves to each image that passes its check. The `AgentImageBuildFailed` alert fires when
a build fails and the alias stays on the previous image.
