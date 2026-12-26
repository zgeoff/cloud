#!/usr/bin/env bash
# Pulls the Nix image that scripts/nix-image.sh pins, unless the Docker daemon holds it already.
# scripts/run-nixos-checks.ts and scripts/switch-geoffcloud.sh run it before their first container,
# with the image they go on to run, because docker run pulls a missing image once and fails on a
# passing registry error, such as the 502 from Docker Hub that failed the nixos-checks job of Main
# run 51911535596:
#
#   bash scripts/pull-nix-image.sh "$NIX_IMAGE"
#
# A pull that fails on its transport, such as a 5xx or a dropped connection, gets up to four tries,
# 10, 30 and 60 s apart. Any other failure, such as a refusal from the registry or a daemon that
# does not answer, ends the script at once with docker's status and output. The output it prints
# drops each URL's query, which can hold a signature, because the job logs are public.
set -uo pipefail

image="${1:?usage: pull-nix-image.sh <image>}"

if docker image inspect "$image" > /dev/null 2>&1; then
  exit 0
fi

# the registry's front end or the connection to it failed, which a later try can get past
transport_errors='\bEOF\b|connection reset|connection refused|broken pipe|i/o timeout|TLS handshake timeout|Client\.Timeout|timeout awaiting|no such host|server misbehaving|http2: client connection lost|http2: server sent GOAWAY|HTTP status: 50[0234]\b|500 Internal Server Error|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout'

# the registry's answer, or the local daemon's absence, which no later try changes, whatever else
# the output holds
refusals='(^|[[:space:]])(denied|unauthorized|forbidden):|\b40[13] (Unauthorized|Forbidden)\b|Cannot connect to the Docker daemon|failed to connect to the docker API'

delays=(10 30 60)
tries=$((${#delays[@]} + 1))

for ((try = 1; ; try++)); do
  status=0
  output="$(docker pull "$image" 2>&1)" || status=$?
  if [ "$status" = 0 ]; then
    exit 0
  fi

  # a URL's user info and query can hold a credential, in any case of its scheme
  printable="$(printf '%s\n' "$output" | sed -E \
    -e 's#([hH][tT][tT][pP][sS]?://)[^/@?"[:space:]]*@#\1<userinfo>@#g' \
    -e 's#([hH][tT][tT][pP][sS]?://[^?"[:space:]]*)\?[^"[:space:]]*#\1?<query>#g')"

  # the quoted request URL can hold a word such as EOF that is no error
  diagnostic="$(printf '%s\n' "$output" | sed -e 's/"[^"]*"/""/g')"

  if [ "$try" -ge "$tries" ] ||
    ! grep -Eiq -e "$transport_errors" <<< "$diagnostic" ||
    grep -Eiq -e "$refusals" <<< "$diagnostic"; then
    echo "pull-nix-image: cannot pull $image: $printable" >&2
    exit "$status"
  fi

  delay="${delays[$((try - 1))]}"
  echo "pull-nix-image: docker pull failed on its transport, try $try of $tries; trying again in $delay s: $printable" >&2
  sleep "$delay"
done
