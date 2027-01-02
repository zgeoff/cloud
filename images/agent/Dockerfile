# The agent image: imp-base plus the tools an agent session runs on an imp.
# It holds binaries only: no configuration, no login state and no secret. atc
# sets those up per session at launch. Build it on the imp host, from a clean
# checkout of the zgeoff/cloud commit on main that the image records:
#   impz images build images/agent --name "agent-$(git rev-parse --short HEAD)"
# docs/runbooks/agent-image.md covers the build, an update and a rollback.
#
# Every pin below is a reviewed change. The image name carries the commit, so
# each build gets a new imp image name and the previous image stays for a
# rollback.

# imp-base, pinned to the multi-arch index digest. Check a bump with:
#   gh attestation verify oci://ghcr.io/zgeoff/imp-base:X.Y.Z --repo zgeoff/impz
FROM ghcr.io/zgeoff/imp-base:9.0.0-rc.16@sha256:5f7057ddb9c6fec3ad5a00cf99c8c3b5bcc0d147e533c623b9a1ae9a2cf5377f

ARG DEBIAN_FRONTEND=noninteractive

# Ubuntu packages are pinned to exact versions, and UBUNTU_SNAPSHOT names a
# snapshot.ubuntu.com moment that holds every one of them. sbin/install-ubuntu-packages
# resolves the pins and their dependencies against that snapshot only, and fetches
# each file from the live archive or the snapshot, so a pin keeps installing after
# Ubuntu replaces that version in the live archive. A bump moves the snapshot and
# the versions together; read the candidates with
#   apt-get update --snapshot <stamp> && apt-cache --snapshot <stamp> policy <package>
# docker-compose-plugin comes from Docker's repository, which keeps old builds.
ARG UBUNTU_SNAPSHOT=20261202T120000Z
ARG GIT_VERSION=1:2.53.0-1ubuntu1.2
ARG BASH_VERSION=5.3-2ubuntu1
ARG JQ_VERSION=1.8.1-4ubuntu2.1
ARG SQLITE3_VERSION=3.46.1-9ubuntu0.5
ARG BUILD_ESSENTIAL_VERSION=12.12ubuntu2.26.04.2
ARG PKG_CONFIG_VERSION=2.5.1-4
ARG PYTHON3_VERSION=3.14.3-0ubuntu2
ARG PYTHON3_PIP_VERSION=25.1.1+dfsg-1ubuntu2
ARG PYTHON_IS_PYTHON3_VERSION=3.13.3-1+build1
ARG UNZIP_VERSION=6.0-29ubuntu1
ARG XZ_UTILS_VERSION=5.8.3-1ubuntu0.1
ARG DOCKER_COMPOSE_VERSION=5.7.0-1~ubuntu.26.04~resolute

# build-essential: native npm modules and Python wheels without a binary build
# need a compiler. sqlite3: the CLI that tests of exported databases run, as GitHub's runners
# ship it. docker-compose-plugin: dev stacks use compose.
COPY sbin/install-ubuntu-packages /tmp/install-ubuntu-packages
RUN /tmp/install-ubuntu-packages "https://snapshot.ubuntu.com/ubuntu/$UBUNTU_SNAPSHOT/" \
      "git=$GIT_VERSION" "bash=$BASH_VERSION" "jq=$JQ_VERSION" \
      "sqlite3=$SQLITE3_VERSION" \
      "build-essential=$BUILD_ESSENTIAL_VERSION" "pkg-config=$PKG_CONFIG_VERSION" \
      "python3=$PYTHON3_VERSION" "python3-venv=$PYTHON3_VERSION" \
      "python3-pip=$PYTHON3_PIP_VERSION" "python-is-python3=$PYTHON_IS_PYTHON3_VERSION" \
      "unzip=$UNZIP_VERSION" "xz-utils=$XZ_UTILS_VERSION" \
      "docker-compose-plugin=$DOCKER_COMPOSE_VERSION" \
 && rm /tmp/install-ubuntu-packages

# Each download below is checked against a sha256 taken from its publisher's
# signed or attested release. The comment above each pin says where the sum
# comes from; a bump repeats that check. noslop's install instead checks each
# npm package against the sha512 that its bun.lock records.

# Every download retries. Plain --retry skips a dropped connection (curl exit 56)
# and an HTTP/2 stream that did not close cleanly (exit 92), so it needs
# --retry-all-errors. The fixed delay keeps a retried 404 to about 10 seconds.
# A connection that does not open within 20 seconds, or a transfer that moves
# less than 1 KiB a second for a minute, ends with exit 28 and retries, so a
# stalled download cannot hold the build until its timeout. A slow transfer
# that keeps moving runs on.
ARG CURL_RETRY="--retry 5 --retry-all-errors --retry-delay 2 --connect-timeout 20 --speed-limit 1024 --speed-time 60"

# Claude Code's native linux-x64 binary. The sum is the linux-x64 checksum in
# the release's manifest.json, whose signature names Anthropic's release key
# (31DD DE24 DDFA B679 F42D 7BD2 BAA9 29FF 1A7E CACE):
#   R=https://downloads.claude.ai/claude-code-releases/$VERSION
#   curl -fsSLO "$R/manifest.json" -O "$R/manifest.json.sig"
#   curl -fsSL https://downloads.claude.ai/keys/claude-code.asc | gpg --import
#   gpg --verify manifest.json.sig manifest.json
#   jq -r '.platforms["linux-x64"].checksum' manifest.json
ARG CLAUDE_CODE_VERSION=2.1.354
ARG CLAUDE_CODE_SHA256=90de4f327e39b750d9592f5c5254b398f43b5dbc6faa91dc688b7006966ed7e5
RUN curl -fsSL ${CURL_RETRY} -o /usr/local/bin/claude \
      "https://downloads.claude.ai/claude-code-releases/${CLAUDE_CODE_VERSION}/linux-x64/claude" \
 && echo "${CLAUDE_CODE_SHA256}  /usr/local/bin/claude" | sha256sum -c - \
 && chmod 0755 /usr/local/bin/claude

# The root-owned binary above is the pin: no background update and no
# `claude update`, which would install another version under ~/.local.
ENV DISABLE_UPDATES=1

# atc's compiled linux-x64 binary, for the session hooks of an atc daemon's
# `cloud` target, which names it as guestATC so the daemon never copies its
# own binary in. The sum is atc-linux-x64's line in the release's SHA256SUMS:
#   gh release download "@zgeoff/atc@$VERSION" -R zgeoff/atc -p SHA256SUMS -p atc-linux-x64
#   sha256sum -c --ignore-missing SHA256SUMS
ARG ATC_VERSION=10.0.0-rc.10
ARG ATC_SHA256=ca8cb5b465b93b1f34b9db55e0899d91ad9c0e6cedfe93c6ea75477acf564311
RUN curl -fsSL ${CURL_RETRY} -o /usr/local/bin/atc \
      "https://github.com/zgeoff/atc/releases/download/%40zgeoff/atc%40${ATC_VERSION}/atc-linux-x64" \
 && echo "${ATC_SHA256}  /usr/local/bin/atc" | sha256sum -c - \
 && chmod 0755 /usr/local/bin/atc

# Codex's full linux package: the codex binary, its bwrap sandbox helper and
# rg. The sum is the asset digest GitHub lists on the release:
#   gh api repos/openai/codex/releases/tags/rust-v$VERSION \
#     --jq '.assets[] | select(.name=="codex-package-x86_64-unknown-linux-musl.tar.gz") | .digest'
ARG CODEX_VERSION=0.180.0
ARG CODEX_SHA256=2cb8bcc392ab7d5a18e767bbd7350fbd88d499ada25d6ba7baaf33dc10b70cb2
RUN curl -fsSL ${CURL_RETRY} -o /tmp/codex.tar.gz \
      "https://github.com/openai/codex/releases/download/rust-v${CODEX_VERSION}/codex-package-x86_64-unknown-linux-musl.tar.gz" \
 && echo "${CODEX_SHA256}  /tmp/codex.tar.gz" | sha256sum -c - \
 && mkdir -p /opt/codex \
 && tar -xzf /tmp/codex.tar.gz -C /opt/codex --no-same-owner \
 && ln -s /opt/codex/bin/codex /usr/local/bin/codex \
 && rm /tmp/codex.tar.gz

# The GitHub CLI. The sum comes from the release's checksums file; check the
# tarball's build provenance first:
#   gh release download v$VERSION -R cli/cli -p "gh_${VERSION}_linux_amd64.tar.gz"
#   gh attestation verify "gh_${VERSION}_linux_amd64.tar.gz" --repo cli/cli
#   sha256sum "gh_${VERSION}_linux_amd64.tar.gz"
ARG GH_VERSION=2.102.0
ARG GH_SHA256=bb766f710eef8ede859c18578c72c327597cd4c8a85b06001b1f3843c6019386
RUN curl -fsSL ${CURL_RETRY} -o /tmp/gh.tar.gz \
      "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_amd64.tar.gz" \
 && echo "${GH_SHA256}  /tmp/gh.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/gh.tar.gz -C /tmp \
 && install -m 0755 "/tmp/gh_${GH_VERSION}_linux_amd64/bin/gh" /usr/local/bin/gh \
 && rm -rf /tmp/gh.tar.gz "/tmp/gh_${GH_VERSION}_linux_amd64"

# The gh-stack extension, for stacked PRs (`gh stack`). gh finds an extension
# only in its extensions folder with a manifest, so install both there. The sum
# is the asset digest GitHub lists on the release:
#   gh api repos/github/gh-stack/releases/tags/v$VERSION \
#     --jq '.assets[] | select(.name == "linux-amd64") | .digest'
ARG GH_STACK_VERSION=0.2.0
ARG GH_STACK_SHA256=577065033b49d4505730ea0ad43ab1b0374b0d9b1308e9765647a6aa8eba3cb7
RUN dir=/root/.local/share/gh/extensions/gh-stack \
 && mkdir -p "$dir" \
 && curl -fsSL ${CURL_RETRY} -o "$dir/gh-stack" \
      "https://github.com/github/gh-stack/releases/download/v${GH_STACK_VERSION}/linux-amd64" \
 && echo "${GH_STACK_SHA256}  $dir/gh-stack" | sha256sum -c - \
 && chmod 0755 "$dir/gh-stack" \
 && printf 'owner: github\nname: gh-stack\nhost: github.com\ntag: v%s\nispinned: true\npath: %s\n' \
      "$GH_STACK_VERSION" "$dir/gh-stack" > "$dir/manifest.yml" \
 && GH_TELEMETRY=0 DO_NOT_TRACK=1 GH_NO_UPDATE_NOTIFIER=1 gh stack --help >/dev/null

# Node 24 from nodejs.org, with npm and corepack. The sum is the tarball's line
# in the release's SHASUMS256.txt.
ARG NODE_VERSION=24.21.0
ARG NODE_SHA256=fd8e59d5a511510f6a298afb548f18c7d2b1be404d8b4a27d94fbe49f56cb2d6
# BuildKit stamps each printed line with its time, so the echoes name the part a
# stalled build stopped in; one RUN keeps the tarball out of the image's layers.
RUN echo "node: downloading" \
 && curl -fsSL ${CURL_RETRY} -o /tmp/node.tar.xz \
      "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
 && echo "node: downloaded, checking the sum" \
 && echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum -c - \
 && echo "node: extracting" \
 && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 --no-same-owner \
      --exclude='*.md' --exclude=LICENSE \
 && echo "node: extracted" \
 && rm /tmp/node.tar.xz

# Bun, at each version that a zgeoff repo pins in its .bun-version, so a session
# runs the Bun its checkout pins: each in /opt/bun/<version>, with
# /opt/bun/default linked to BUN_VERSION. /usr/local/bin/bun and
# bunx are bin/bun.sh, which runs the version that the nearest .bun-version pins,
# and the default without one. A repo that moves to a version no pin below
# names adds a pin here, and the release check fails until it does
# (scripts/check-bun-pins.ts). Each sum is bun-linux-x64.zip's line in the
# release's SHASUMS256.txt.
#
# BUN_VERSION is not always the newest: noslop and boxxy below run on it, so it
# is the Bun that @noslop/cli names in its engines, and it moves when that does.
ARG BUN_VERSION=1.4.5
ARG BUN_SHA256=94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb
ARG BUN_NEXT_VERSION=1.5.0
ARG BUN_NEXT_SHA256=a88270d43012c3dd0bf41f1977af753851c383b179c889ae1dba822c43533b8e
ARG BUN_OLDER_VERSION=1.4.4
ARG BUN_OLDER_SHA256=bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c
ARG BUN_OLDEST_VERSION=1.4.3
ARG BUN_OLDEST_SHA256=3e730528d89775f03f87f05c06787c4df4099d0a37f3f252e7b829cb23816e18
# slooks still pins 1.3.13
ARG BUN_LEGACY_VERSION=1.3.13
ARG BUN_LEGACY_SHA256=79c0771fa8b92c33aae41e15a0e0d307ea99d0e2f00317c71c6c53237a78e25a
RUN for pin in "$BUN_VERSION $BUN_SHA256" "$BUN_NEXT_VERSION $BUN_NEXT_SHA256" \
      "$BUN_OLDER_VERSION $BUN_OLDER_SHA256" "$BUN_OLDEST_VERSION $BUN_OLDEST_SHA256" \
      "$BUN_LEGACY_VERSION $BUN_LEGACY_SHA256"; do \
      version=${pin% *} sum=${pin#* } \
   && curl -fsSL ${CURL_RETRY} -o /tmp/bun.zip \
        "https://github.com/oven-sh/bun/releases/download/bun-v${version}/bun-linux-x64.zip" \
   && echo "${sum}  /tmp/bun.zip" | sha256sum -c - \
   && unzip -q /tmp/bun.zip -d /tmp \
   && install -D -m 0755 /tmp/bun-linux-x64/bun "/opt/bun/${version}/bun" \
   && ln -s bun "/opt/bun/${version}/bunx" \
   && rm -rf /tmp/bun.zip /tmp/bun-linux-x64 \
   || exit 1; \
    done \
 && ln -s "$BUN_VERSION" /opt/bun/default
COPY bin/bun.sh /usr/local/bin/bun
RUN ln -s bun /usr/local/bin/bunx

# A Claude Code SessionStart hook that installs the packages a checkout locks, when it has no
# node_modules, so a repo's hooks import the versions its bun.lock pins and never the newest one
# that Bun's auto-install takes. It is a managed settings drop-in, so it adds to the session's own
# hooks and needs no change to the config that atc writes per session.
COPY sbin/install-checkout-packages.sh /usr/local/sbin/install-checkout-packages
COPY claude-code/managed-settings.d/install-checkout-packages.json \
     /etc/claude-code/managed-settings.d/install-checkout-packages.json

# Auto memory off for every session: a session writes nothing to Claude Code's own memory folder,
# and its system prompt offers no memory. Managed settings sit above every other settings level.
COPY claude-code/managed-settings.d/disable-auto-memory.json \
     /etc/claude-code/managed-settings.d/disable-auto-memory.json

# Go from the GitHub release of actions/go-versions, because the host's path to
# go.dev's download CDN can run at tens of KB/s. That release repacks go.dev's
# linux-amd64 tarball without its go/ folder and adds the Actions installer
# setup.sh, which the build removes. The sum is the release asset's sha256
# digest, taken after its unpacked tree matches the go.dev tarball's, whose
# sha256 https://go.dev/dl/?mode=json lists. A bump finds the release, whose tag
# is the version and a run id, and checks it with:
#   gh api 'repos/actions/go-versions/releases?per_page=100' --jq '.[]
#     | select(.tag_name | startswith("'"$VERSION"'-")) | .tag_name, (.assets[]
#     | select(.name == "go-'"$VERSION"'-linux-x64.tar.gz") | .digest)'
#   curl -fsSLO "https://go.dev/dl/go$VERSION.linux-amd64.tar.gz"   # check its listed sha256
#   curl -fsSLO "https://github.com/actions/go-versions/releases/download/$TAG/go-$VERSION-linux-x64.tar.gz"
#   mkdir dev gh && tar -xzf "go$VERSION.linux-amd64.tar.gz" -C dev && tar -xzf "go-$VERSION-linux-x64.tar.gz" -C gh
#   rm gh/setup.sh && diff -r --no-dereference dev/go gh   # prints nothing
ARG GO_VERSION=1.27.1
ARG GO_RELEASE=1.27.1-33583469715
ARG GO_SHA256=6f00fbc5b337fbf00581b7ced382fecdc4fa9493aef971277652a25f7aa14c6e
RUN curl -fsSL ${CURL_RETRY} -o /tmp/go.tar.gz \
      "https://github.com/actions/go-versions/releases/download/${GO_RELEASE}/go-${GO_VERSION}-linux-x64.tar.gz" \
 && echo "${GO_SHA256}  /tmp/go.tar.gz" | sha256sum -c - \
 && mkdir /usr/local/go \
 && tar -xzf /tmp/go.tar.gz -C /usr/local/go \
 && rm /tmp/go.tar.gz /usr/local/go/setup.sh

# uv and uvx. The sum is the release's uv-x86_64-unknown-linux-gnu.tar.gz.sha256.
ARG UV_VERSION=0.12.23
ARG UV_SHA256=9167d72b3319674b6303c4cbe071854bba13ebdf3d76b1a7cbdc175471fb66d6
RUN curl -fsSL ${CURL_RETRY} -o /tmp/uv.tar.gz \
      "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-x86_64-unknown-linux-gnu.tar.gz" \
 && echo "${UV_SHA256}  /tmp/uv.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/uv.tar.gz -C /tmp \
 && install -m 0755 /tmp/uv-x86_64-unknown-linux-gnu/uv /tmp/uv-x86_64-unknown-linux-gnu/uvx \
      /usr/local/bin/ \
 && rm -rf /tmp/uv.tar.gz /tmp/uv-x86_64-unknown-linux-gnu

# The 1Password CLI, for 1Password Connect. The zip holds op and op.sig; check
# the signature against 1Password's code-signing key
# (3FEF 9748 469A DBE1 5DA7 CA80 AC2D 6274 2012 EA22), then take the zip's sum:
#   curl -fsSLO https://cache.agilebits.com/dist/1P/op2/pkg/v$VERSION/op_linux_amd64_v$VERSION.zip
#   unzip op_linux_amd64_v$VERSION.zip op op.sig
#   curl -fsSL https://downloads.1password.com/linux/keys/1password.asc | gpg --import
#   gpg --verify op.sig op && sha256sum op_linux_amd64_v$VERSION.zip
ARG OP_VERSION=2.40.0
ARG OP_SHA256=74277219e8da60958c00f9aee9d2023225e98fdda8bfd2156a5d9e85e0edaab3
RUN curl -fsSL ${CURL_RETRY} -o /tmp/op.zip \
      "https://cache.agilebits.com/dist/1P/op2/pkg/v${OP_VERSION}/op_linux_amd64_v${OP_VERSION}.zip" \
 && echo "${OP_SHA256}  /tmp/op.zip" | sha256sum -c - \
 && unzip -q /tmp/op.zip op -d /tmp/op \
 && install -m 0755 /tmp/op/op /usr/local/bin/op \
 && rm -rf /tmp/op.zip /tmp/op

# The auto-mode CLI and its Claude Code mod, from the npm tarball. The package
# has no dependencies. The mod sits at the fixed path /opt/auto-mode/mods/auto-mode,
# for --plugin-dir. The sum is the tarball's. The release bump (scripts/release/) checks the
# tarball against npm's dist.integrity, its sha512, and writes this pin:
#   npm view auto-mode@$VERSION dist.tarball dist.integrity
ARG AUTO_MODE_VERSION=4.0.10
ARG AUTO_MODE_SHA256=29e784bf09af392b5ddc9ac3f580b7519e511941559be3e421505b01d50d9450
RUN curl -fsSL ${CURL_RETRY} -o /tmp/auto-mode.tgz \
      "https://registry.npmjs.org/auto-mode/-/auto-mode-${AUTO_MODE_VERSION}.tgz" \
 && echo "${AUTO_MODE_SHA256}  /tmp/auto-mode.tgz" | sha256sum -c - \
 && mkdir -p /opt/auto-mode \
 && tar -xzf /tmp/auto-mode.tgz -C /opt/auto-mode --strip-components=1 --no-same-owner \
 && chmod 0755 /opt/auto-mode/dist/cli.js \
 && ln -s /opt/auto-mode/dist/cli.js /usr/local/bin/auto-mode \
 && rm /tmp/auto-mode.tgz

# noslop, the pull request reviewer, from the npm package @noslop/cli. It needs
# its npm dependencies, so noslop/ holds a package.json and the bun.lock that
# pins every package with its sha512, and the build installs that lock with no
# lifecycle scripts. noslop/bunfig.toml carries the repository's release-age
# gate. NOSLOP_VERSION repeats the version noslop/package.json pins, so the
# image check knows it, and the build fails when the two differ. The release
# bump (scripts/release/) writes both and regenerates the lock:
#   cd images/agent/noslop && bun install --lockfile-only --no-cache
# bin/noslop runs the CLI on /opt/bun/default, whatever Bun a checkout pins.
ARG NOSLOP_VERSION=0.5.5
COPY noslop/package.json noslop/bun.lock noslop/bunfig.toml /opt/noslop/
RUN jq -e --arg version "$NOSLOP_VERSION" '.dependencies["@noslop/cli"] == $version'       /opt/noslop/package.json > /dev/null  && cd /opt/noslop  && BUN_INSTALL_CACHE_DIR=/tmp/noslop-cache /opt/bun/default/bun install       --frozen-lockfile --production --ignore-scripts  && rm -rf /tmp/noslop-cache
COPY bin/noslop /usr/local/bin/noslop

# boxxy's CLI, from the npm package @boxxy/cli, installed the way noslop is above: boxxy/ holds a
# package.json and the bun.lock that pins every package with its sha512, and boxxy/bunfig.toml
# carries the release-age gate. BOXXY_CLI_VERSION repeats the version boxxy/package.json pins, so the
# image check knows it, and the build fails when the two differ. The release bump writes both and
# regenerates the lock:
#   cd images/agent/boxxy && bun install --lockfile-only --no-cache
# bin/boxxy runs the CLI on /opt/bun/default, whatever Bun a checkout pins.
ARG BOXXY_CLI_VERSION=0.16.2
COPY boxxy/package.json boxxy/bun.lock boxxy/bunfig.toml /opt/boxxy/
RUN jq -e --arg version "$BOXXY_CLI_VERSION" '.dependencies["@boxxy/cli"] == $version'       /opt/boxxy/package.json > /dev/null  && cd /opt/boxxy  && BUN_INSTALL_CACHE_DIR=/tmp/boxxy-cache /opt/bun/default/bun install       --frozen-lockfile --production --ignore-scripts  && rm -rf /tmp/boxxy-cache
COPY bin/boxxy /usr/local/bin/boxxy

# stickybeak's CLI, from the npm package @stickybeak/cli, installed the way boxxy's is above, from
# stickybeak/. STICKYBEAK_CLI_VERSION repeats the version stickybeak/package.json pins, and the
# release bump writes both and regenerates the lock:
#   cd images/agent/stickybeak && bun install --lockfile-only --no-cache
# @stickybeak/cli needs Bun 1.5 in its engines, which is newer than the default, so bin/stickybeak
# runs it on BUN_NEXT_VERSION, through the link that the build makes beside the install.
ARG STICKYBEAK_CLI_VERSION=0.1.2
COPY stickybeak/package.json stickybeak/bun.lock stickybeak/bunfig.toml /opt/stickybeak/
RUN jq -e --arg version "$STICKYBEAK_CLI_VERSION" '.dependencies["@stickybeak/cli"] == $version' \
      /opt/stickybeak/package.json > /dev/null \
 && cd /opt/stickybeak \
 && BUN_INSTALL_CACHE_DIR=/tmp/stickybeak-cache /opt/bun/default/bun install \
      --frozen-lockfile --production --ignore-scripts \
 && rm -rf /tmp/stickybeak-cache \
 && ln -s "/opt/bun/$BUN_NEXT_VERSION/bun" /opt/stickybeak/bun
COPY bin/stickybeak /usr/local/bin/stickybeak

# gitleaks, which the zgeoff repos' pre-commit hooks run on every commit. The sum
# is the linux_x64 tarball's line in the release's gitleaks_<version>_checksums.txt:
#   gh release download v$VERSION -R gitleaks/gitleaks -p "gitleaks_${VERSION}_checksums.txt"
ARG GITLEAKS_VERSION=8.30.1
ARG GITLEAKS_SHA256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
RUN curl -fsSL ${CURL_RETRY} -o /tmp/gitleaks.tar.gz \
      "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" \
 && echo "${GITLEAKS_SHA256}  /tmp/gitleaks.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/gitleaks.tar.gz -C /tmp gitleaks \
 && install -m 0755 /tmp/gitleaks /usr/local/bin/gitleaks \
 && rm /tmp/gitleaks.tar.gz /tmp/gitleaks

# shellcheck and shfmt, which the atc and imp pre-push lint:shell hooks run, at
# the versions those repos' CI pins. Neither release publishes a checksums file,
# so each sum is the asset digest GitHub lists on the release:
#   gh api repos/koalaman/shellcheck/releases/tags/v$VERSION \
#     --jq '.assets[] | select(.name=="shellcheck-v'"$VERSION"'.linux.x86_64.tar.xz") | .digest'
#   gh api repos/mvdan/sh/releases/tags/v$VERSION \
#     --jq '.assets[] | select(.name=="shfmt_v'"$VERSION"'_linux_amd64") | .digest'
ARG SHELLCHECK_VERSION=0.11.0
ARG SHELLCHECK_SHA256=8c3be12b05d5c177a04c29e3c78ce89ac86f1595681cab149b65b97c4e227198
RUN curl -fsSL ${CURL_RETRY} -o /tmp/shellcheck.tar.xz \
      "https://github.com/koalaman/shellcheck/releases/download/v${SHELLCHECK_VERSION}/shellcheck-v${SHELLCHECK_VERSION}.linux.x86_64.tar.xz" \
 && echo "${SHELLCHECK_SHA256}  /tmp/shellcheck.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/shellcheck.tar.xz -C /tmp "shellcheck-v${SHELLCHECK_VERSION}/shellcheck" \
 && install -m 0755 "/tmp/shellcheck-v${SHELLCHECK_VERSION}/shellcheck" /usr/local/bin/shellcheck \
 && rm -rf /tmp/shellcheck.tar.xz "/tmp/shellcheck-v${SHELLCHECK_VERSION}"

ARG SHFMT_VERSION=3.13.1
ARG SHFMT_SHA256=fb096c5d1ac6beabbdbaa2874d025badb03ee07929f0c9ff67563ce8c75398b1
RUN curl -fsSL ${CURL_RETRY} -o /usr/local/bin/shfmt \
      "https://github.com/mvdan/sh/releases/download/v${SHFMT_VERSION}/shfmt_v${SHFMT_VERSION}_linux_amd64" \
 && echo "${SHFMT_SHA256}  /usr/local/bin/shfmt" | sha256sum -c - \
 && chmod 0755 /usr/local/bin/shfmt

# actionlint, which the zgeoff repos' workflow checks run, at the version the
# zgeoff/tools CI pins. The sum is the linux_amd64 tarball's line in the
# release's actionlint_<version>_checksums.txt:
#   gh release download v$VERSION -R rhysd/actionlint -p "actionlint_${VERSION}_checksums.txt"
ARG ACTIONLINT_VERSION=1.7.12
ARG ACTIONLINT_SHA256=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
RUN curl -fsSL ${CURL_RETRY} -o /tmp/actionlint.tar.gz \
      "https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz" \
 && echo "${ACTIONLINT_SHA256}  /tmp/actionlint.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/actionlint.tar.gz -C /tmp actionlint \
 && install -m 0755 /tmp/actionlint /usr/local/bin/actionlint \
 && rm /tmp/actionlint.tar.gz /tmp/actionlint

# Chrome for Testing, for a repo's browser lanes, which drive Chrome through Bun.WebView as CI's
# runners do. Ubuntu packages Chromium only as a snap. The library pins hold every library that
# `ldd /opt/chrome/chrome` lists and imp-base lacks, through their dependencies; Chrome loads GTK
# only for a window, so headless runs need none. fonts-liberation gives a page its text fonts.
# Google publishes no sum file, so the sum is taken after the zip's MD5 matches the md5 that
# Google's storage lists for the object:
#   V=$VERSION; U=https://storage.googleapis.com/chrome-for-testing-public/$V/linux64/chrome-linux64.zip
#   curl -fsSI "$U" | grep 'x-goog-hash: md5='
#   curl -fsSLO "$U" && openssl dgst -md5 -binary chrome-linux64.zip | base64 && sha256sum chrome-linux64.zip
# A bump reads the stable version from
# https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions.json, then checks
# that the zip's deb.deps names no library the pins below lack.
ARG CHROME_VERSION=156.0.8078.80
ARG CHROME_SHA256=b711c720f774be355197f32edf37e0651418ba036d92446ee2da19ac017540a7
ARG LIBNSS3_VERSION=2:3.120-1ubuntu2.2
ARG LIBATK_BRIDGE_VERSION=2.60.4-0ubuntu0.1
ARG LIBCUPS2_VERSION=2.4.16-1ubuntu1.3
ARG LIBGBM1_VERSION=26.0.8-1ubuntu0.3
ARG LIBASOUND2_VERSION=1.2.15.3-1ubuntu1.2
ARG LIBXKBCOMMON0_VERSION=1.13.1-1
ARG LIBXCOMPOSITE1_VERSION=1:0.4.6-1build1
ARG LIBXDAMAGE1_VERSION=1:1.1.7-1
ARG LIBXFIXES3_VERSION=1:6.0.0-2build2
ARG LIBXRANDR2_VERSION=2:1.5.4-1build1
ARG LIBPANGO_VERSION=1.57.0-1
ARG LIBCAIRO2_VERSION=1.18.4-3
ARG FONTS_LIBERATION_VERSION=1:2.1.5-3build1
COPY sbin/install-ubuntu-packages /tmp/install-ubuntu-packages
RUN /tmp/install-ubuntu-packages "https://snapshot.ubuntu.com/ubuntu/$UBUNTU_SNAPSHOT/" \
      "libnss3=$LIBNSS3_VERSION" "libatk-bridge2.0-0t64=$LIBATK_BRIDGE_VERSION" \
      "libcups2t64=$LIBCUPS2_VERSION" "libgbm1=$LIBGBM1_VERSION" \
      "libasound2t64=$LIBASOUND2_VERSION" "libxkbcommon0=$LIBXKBCOMMON0_VERSION" \
      "libxcomposite1=$LIBXCOMPOSITE1_VERSION" "libxdamage1=$LIBXDAMAGE1_VERSION" \
      "libxfixes3=$LIBXFIXES3_VERSION" "libxrandr2=$LIBXRANDR2_VERSION" \
      "libpango-1.0-0=$LIBPANGO_VERSION" "libcairo2=$LIBCAIRO2_VERSION" \
      "fonts-liberation=$FONTS_LIBERATION_VERSION" \
 && rm /tmp/install-ubuntu-packages
# A connection to Google's storage can run at about 50 KB/s while a new one runs at several MB/s, and
# at 50 KB/s the 200 MB zip outlasts the host build's timeout. So a transfer under 1 MiB/s for 30
# seconds ends with exit 28 and goes on from its last byte on a new connection. The build's network
# can stay under 1 MiB/s on every connection, so each attempt keeps the bytes it fetched.
COPY sbin/download-with-resume.sh /tmp/download-with-resume
RUN echo "chrome: downloading" \
 && /tmp/download-with-resume /tmp/chrome.zip \
      "https://storage.googleapis.com/chrome-for-testing-public/${CHROME_VERSION}/linux64/chrome-linux64.zip" \
      --connect-timeout 20 --speed-limit 1048576 --speed-time 30 \
 && echo "${CHROME_SHA256}  /tmp/chrome.zip" | sha256sum -c - \
 && unzip -q /tmp/chrome.zip -d /tmp \
 && mv /tmp/chrome-linux64 /opt/chrome \
 && rm /tmp/chrome.zip /tmp/download-with-resume

# Bun.WebView starts Chrome through bin/chromium, which adds --no-sandbox for root. Bun reads
# BUN_CHROME_PATH before it searches PATH.
COPY bin/chromium /usr/local/bin/chromium
ENV BUN_CHROME_PATH=/usr/local/bin/chromium

# A boot service that sets vm.overcommit_memory=1 in the guest once at each
# boot. oxlint's allocator reserves more address space than a 2 GiB imp holds
# and aborts under the kernel's default heuristic; with overcommit it runs in
# about 230 MiB. The imp agent runs each file in services.d at boot.
COPY services.d/overcommit.json /etc/imp/services.d/overcommit.json

# A boot service that turns on a swapfile of up to 2 GiB, made at the first
# boot and sized from the free disk space. A type-aware lint holds about
# 1.4 GiB, which leaves a 2 GiB imp without free memory; with no swap the guest
# stops answering, and with swap it slows down.
# Git keeps the script executable, and COPY keeps its mode.
COPY sbin/setup-swap.sh /usr/local/sbin/setup-swap
COPY services.d/swap.json /etc/imp/services.d/swap.json

ENV PATH=/root/go/bin:/usr/local/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
