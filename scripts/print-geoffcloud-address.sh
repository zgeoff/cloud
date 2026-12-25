#!/usr/bin/env bash
# Prints geoffcloud's tailnet address from packages/topology/constants.json, the one default host of
# the bash scripts. An address keeps working when the host's name changes, or its DNS fails.
#
#   host="${GEOFFCLOUD_HOST:-root@$(bash scripts/print-geoffcloud-address.sh)}"
#
# It fails, printing nothing on stdout, when the file is missing or holds no address, so a caller
# under set -e stops before it reaches a host.
set -euo pipefail

jq -er '.tailnet.nodes.geoffcloud.address // error("the topology holds no tailnet address for geoffcloud")' \
  "$(dirname "${BASH_SOURCE[0]}")/../packages/topology/constants.json"
