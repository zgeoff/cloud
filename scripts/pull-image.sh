#!/usr/bin/env bash
# Pulls a pinned image, unless Docker already holds it. The scripts that run a container or build
# on a pinned base call this first, so a pull that the registry fails is tried again, where
# `docker run` or `docker build` would fail on it, as Main's nixos-checks did on 2026-12-26 with a
# 502 from Docker Hub, and its test-atc-gateway-fixture did on 2026-12-27 with an i/o timeout:
#
#   bash scripts/pull-image.sh -i <image>
#
# It tries the pull 4 times, waiting 10 s, 30 s and 60 s between them. It prints nothing and exits
# 0 when Docker holds the image, and exits with the last pull's status when no pull succeeds. It
# pulls nothing and exits 1 with docker's error when it cannot ask Docker for the image at all.
set -euo pipefail

usage() {
  echo "usage: pull-image.sh -i <image>" >&2
  exit 2
}

image=''
while getopts ':i:' flag; do
  case "$flag" in
    i) image="$OPTARG" ;;
    *) usage ;;
  esac
done
shift $((OPTIND - 1))
if [ "$#" -ne 0 ] || [ -z "$image" ]; then
  usage
fi

# its error alone: a failed inspect also prints an empty line on stdout
if inspected="$(docker image inspect --format '{{.Id}}' "$image" 2>&1 > /dev/null)"; then
  exit 0
fi
# any other failure, such as a daemon it cannot reach, no pull would get past
case "$inspected" in
  *"No such image"*) ;;
  *)
    echo "$inspected" >&2
    exit 1
    ;;
esac

# Each pull and wait runs as a child that a SIGTERM, SIGINT or SIGHUP to this script stops too, so a
# cancelled caller leaves no pull running on the daemon. bash runs a trap only once its foreground
# child exits, so the child runs in the background and the script waits on it. The trap stops every
# job in bash's job table, which bash fills at the fork, so a signal that lands before `$!` is read
# still finds the child.
stop() {
  local job
  for job in $(jobs -p); do
    kill -TERM "$job" 2> /dev/null || true
  done
  exit "$1"
}
trap 'stop 143' TERM
trap 'stop 130' INT
trap 'stop 129' HUP

run_child() {
  "$@" &
  local status=0
  wait "$!" || status=$?
  return "$status"
}

attempt=1
for delay in 10 30 60; do
  if run_child docker pull --quiet "$image" > /dev/null; then
    exit 0
  fi
  echo "pull-image.sh: pull $attempt of 4 of $image failed; trying again in ${delay}s" >&2
  run_child sleep "$delay"
  attempt=$((attempt + 1))
done
run_child docker pull --quiet "$image" > /dev/null
