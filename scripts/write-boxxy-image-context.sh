#!/usr/bin/env bash
# Write the boxxy image's build context into <dir>:
#
#   server/  the server install, deploy/boxxy without its tests, with its production node_modules,
#            installed from its bun.lock with no lifecycle scripts
#   noslop/  noslop's CLI, installed from images/agent/noslop's bun.lock, the agent image's pin
#   codex/   Codex's linux package at the version and sha256 that images/agent/Dockerfile pins
#
# and images/boxxy/Dockerfile and noslop.sh beside them. The server runs on Bun from source,
# because its evaluator and the agent SDK each start a child process from a file in node_modules.
#
#   bash scripts/write-boxxy-image-context.sh <dir>
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [ "$#" != 1 ]; then
  echo "usage: write-boxxy-image-context.sh <dir>" >&2
  exit 2
fi
context="$1"
mkdir -p "$context/server/src" "$context/noslop" "$context/codex"

cp deploy/boxxy/server.ts deploy/boxxy/package.json deploy/boxxy/bun.lock deploy/boxxy/bunfig.toml \
  "$context/server/"
for file in deploy/boxxy/src/*.ts; do
  case "$file" in
    *.test.ts) ;;
    *) cp "$file" "$context/server/src/" ;;
  esac
done
(cd "$context/server" && bun install --frozen-lockfile --production --ignore-scripts > /dev/null)
# the base links glibc, so the agent SDK's musl build of Claude Code never runs
rm -rf "$context"/server/node_modules/.bun/@anthropic-ai+claude-agent-sdk-linux-x64-musl@*

cp images/agent/noslop/package.json images/agent/noslop/bun.lock images/agent/noslop/bunfig.toml \
  "$context/noslop/"
(cd "$context/noslop" && bun install --frozen-lockfile --production --ignore-scripts > /dev/null)

read_agent_arg() {
  sed -n "s/^ARG $1=//p" images/agent/Dockerfile
}
codex_version="$(read_agent_arg CODEX_VERSION)"
codex_sha256="$(read_agent_arg CODEX_SHA256)"
if [ -z "$codex_version" ] || [ -z "$codex_sha256" ]; then
  echo "write-boxxy-image-context: images/agent/Dockerfile pins no CODEX_VERSION or CODEX_SHA256" >&2
  exit 1
fi
codex_tarball="$context/codex.tar.gz"
curl -fsSL --retry 3 -o "$codex_tarball" \
  "https://github.com/openai/codex/releases/download/rust-v${codex_version}/codex-package-x86_64-unknown-linux-musl.tar.gz"
echo "${codex_sha256}  $codex_tarball" | sha256sum -c - > /dev/null
tar -xzf "$codex_tarball" -C "$context/codex" --no-same-owner
rm "$codex_tarball"

cp images/boxxy/Dockerfile images/boxxy/noslop.sh "$context/"
