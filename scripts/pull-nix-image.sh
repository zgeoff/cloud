#!/usr/bin/env bash
# Pulls the Nix image that scripts/nix-image.sh pins, unless the Docker daemon holds it already.
# scripts/run-nixos-checks.ts and scripts/switch-geoffcloud.sh run it before their first container,
# because docker run pulls a missing image once and fails on a passing registry error, such as the
# 502 from Docker Hub that failed the nixos-checks job of Main run 51911535596:
#
#   bash scripts/pull-nix-image.sh
#
# A pull that fails on its transport, such as a 5xx or a dropped connection, gets up to four tries,
# 10, 30 and 60 s apart. Any other failure, such as a refusal from the registry or a daemon that
# does not answer, ends the script at once with docker's status and output.
set -uo pipefail

# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/nix-image.sh"

if docker image inspect "$NIX_IMAGE" > /dev/null 2>&1; then
  exit 0
fi

# the registry's front end or the connection to it failed, which a later try can get past
transport_errors='\bEOF\b|connection reset|connection refused|broken pipe|i/o timeout|TLS handshake timeout|Client\.Timeout|timeout awaiting|no such host|server misbehaving|http2: client connection lost|http2: server sent GOAWAY|HTTP status: 50[234]\b|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout'

# the registry's answer, which no later try changes, whatever else the output holds
refusals='(^|[[:space:]])(denied|unauthorized|forbidden):|\b40[13] (Unauthorized|Forbidden)\b'

delays=(10 30 60)
tries=$((${#delays[@]} + 1))

for ((try = 1; ; try++)); do
  status=0
  output="$(docker pull "$NIX_IMAGE" 2>&1)" || status=$?
  if [ "$status" = 0 ]; then
    exit 0
  fi

  # the quoted request URL and the digest can hold a word such as EOF that is no error
  diagnostic="$(printf '%s\n' "$output" | sed -e 's/"[^"]*"/""/g' -e "s/${NIX_IMAGE##*:}//g")"

  if [ "$try" -ge "$tries" ] ||
    ! grep -Eiq -e "$transport_errors" <<< "$diagnostic" ||
    grep -Eiq -e "$refusals" <<< "$diagnostic"; then
    echo "pull-nix-image: cannot pull $NIX_IMAGE: $output" >&2
    exit "$status"
  fi

  delay="${delays[$((try - 1))]}"
  echo "pull-nix-image: docker pull failed on its transport, try $try of $tries; trying again in $delay s: $output" >&2
  sleep "$delay"
done
