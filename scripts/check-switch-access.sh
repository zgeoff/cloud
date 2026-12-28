#!/usr/bin/env bash
# Holds the switch-host job when it cannot reach the host over ssh: the first step after the job
# joins the tailnet. It runs `true` on the host as the switch identity does. With the identity set
# up (docs/runbooks/prod-apply.md#set-up-the-host-switch-identity) the tailnet's SSH rule lets the
# job's tag in as root, and the command succeeds. Without it, ssh fails, and the job must not go on
# to a build that cannot reach the host.
#
# It exits 0 and prints nothing when ssh reaches the host. When ssh fails it prints "held: <why>"
# with what ssh said on stderr, names the owner's set-up, and exits 3, the status of a held switch.
# An argument is a usage error (exit 2).
#
#   GEOFFCLOUD_HOST=<user@host> bash scripts/check-switch-access.sh
#
# The host is root at geoffcloud's tailnet address when GEOFFCLOUD_HOST is unset, as for
# switch-geoffcloud.sh, so both reach it under the one name that known_hosts holds.
#
# With SWITCH_TARGET=geoffcloud-home the host is the home server, and GEOFFCLOUD_HOME_HOST names
# another destination for it. That server can be off, so a failed ssh is a failed switch (exit 1),
# never a held one.
set -euo pipefail

# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/switch-target.sh"

if [ "$#" != 0 ]; then
  echo "usage: check-switch-access.sh" >&2
  exit 2
fi
host="${switch_host_override:-root@$(bash "$(dirname "${BASH_SOURCE[0]}")/print-geoffcloud-address.sh" "$switch_node")}"

# A fresh runner has no known_hosts, and the switch's copy step mounts it, so the job's ssh calls
# learn the host's key on first use (accept-new), starting with the one below. Trusting it on first
# use is safe here: the job reaches the host only inside the tailnet, whose keys already prove which
# node answers.
mkdir -p "$HOME/.ssh"
echo 'StrictHostKeyChecking accept-new' >> "$HOME/.ssh/config"

status=0
said="$(timeout 120 ssh -o BatchMode=yes "$host" true 2>&1)" || status=$?
if [ "$status" != 0 ]; then
  said="$(tr -d '\r' <<< "$said")"
  if [ "$switch_target" = geoffcloud-home ]; then
    echo "the job cannot ssh to $host (exit $status; ssh said: ${said:-nothing}). Check that the server is on and in the tailnet, and its set-up in docs/runbooks/home-server.md#let-the-main-run-switch-it, then rerun the job." >&2
    exit 1
  fi
  echo "held: the job cannot ssh to $host (exit $status; ssh said: ${said:-nothing}). Finish the host-switch identity set-up in docs/runbooks/prod-apply.md#set-up-the-host-switch-identity, then rerun the job." >&2
  exit 3
fi
