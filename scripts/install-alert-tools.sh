#!/usr/bin/env bash
# Install the binaries of the offline alert checks into a cache directory, so the checks run with no
# Docker: promtool and amtool from the Prometheus and Alertmanager releases that the
# kube-prometheus-stack chart in infra/observability/metrics-chart.ts pins, and Helm at the
# release the chart tests render with. Each release's tarball is checked against the SHA-256 pinned
# below before anything is extracted, and a failed download or a checksum that does not match fails
# the script. A tool that the cache already holds at its pinned version is not downloaded again.
#
# The cache is ALERT_TOOLS_DIR, or ~/.cache/cloud-alert-tools. Each tool lives in a directory named
# for its version, and bin/ holds a link to each binary. A bump of a pin installs beside the old
# version and moves the link.
#
#   bash scripts/install-alert-tools.sh
#
# The tests find the binaries through scripts/src/test-utils/shell/alert-tools.sh.
set -euo pipefail

dir="${ALERT_TOOLS_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/cloud-alert-tools}"
bin="$dir/bin"
mkdir -p "$bin"

# install_tool <name> <version> <url> <sha256> <binary…>: downloads the archive, checks it, and
# extracts the binaries, each at the archive's member path <member>, into <dir>/<name>-<version>/
# install_tool prom 3.15.0 <url> <sha> promtool prometheus-3.15.0.linux-amd64/promtool
install_tool() {
  local name="$1" version="$2" url="$3" sha="$4"
  shift 4
  local target="$dir/$name-$version" archive pair binary member
  if [ -d "$target" ]; then
    for pair in "$@"; do
      ln -sfn "$target/${pair%%=*}" "$bin/${pair%%=*}"
    done
    return 0
  fi
  archive="$(mktemp "$dir/download.XXXXXX")"
  curl -fsSL --retry 3 --retry-all-errors -o "$archive" "$url"
  if ! echo "$sha  $archive" | sha256sum -c --quiet - > /dev/null 2>&1; then
    rm -f "$archive"
    echo "install-alert-tools: $url does not match its pinned SHA-256" >&2
    exit 1
  fi
  mkdir -p "$target.partial"
  for pair in "$@"; do
    binary="${pair%%=*}"
    member="${pair#*=}"
    tar -xzf "$archive" -C "$target.partial" --strip-components="$(awk -F/ '{print NF-1}' <<< "$member")" "$member"
    chmod +x "$target.partial/$binary"
  done
  rm -f "$archive"
  mv "$target.partial" "$target"
  for pair in "$@"; do
    ln -sfn "$target/${pair%%=*}" "$bin/${pair%%=*}"
  done
}

install_tool prometheus 3.15.0 \
  https://github.com/prometheus/prometheus/releases/download/v3.15.0/prometheus-3.15.0.linux-amd64.tar.gz \
  2a542df32eac02ee17b9d844fb2aa1de00dafa5476579ba8a3ba862e9d572ea0 \
  promtool=prometheus-3.15.0.linux-amd64/promtool
install_tool alertmanager 0.34.1 \
  https://github.com/prometheus/alertmanager/releases/download/v0.34.1/alertmanager-0.34.1.linux-amd64.tar.gz \
  265b9d1e55ef0d5306a436018af6d2b686c2ce051f03d968f7464ecb1372a7e8 \
  amtool=alertmanager-0.34.1.linux-amd64/amtool
install_tool helm 3.19.0 \
  https://get.helm.sh/helm-v3.19.0-linux-amd64.tar.gz \
  a7f81ce08007091b86d8bd696eb4d86b8d0f2e1b9f6c714be62f82f96a594496 \
  helm=linux-amd64/helm
