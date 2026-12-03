#!/usr/bin/env bash
# Push the agent image that `bun run test:agent-image` built, as cloud/agent-image, to GHCR as
# ghcr.io/zgeoff/cloud-agent-image:<commit> unless that tag is already published: the main run's
# test-agent-image job runs it on a push. It logs docker in to ghcr.io as GITHUB_ACTOR with GH_TOKEN
# on stdin. A published tag is immutable: it skips a tag the registry already holds, and pushes
# only when the registry confirms the tag is missing; any other lookup error stops the run. The
# outcome is a line in GITHUB_STEP_SUMMARY, with the digest.
#
#   GH_TOKEN=… GITHUB_ACTOR=… GITHUB_SHA=… GITHUB_STEP_SUMMARY=… bash scripts/publish-agent-image.sh
set -euo pipefail

: "${GH_TOKEN:?set GH_TOKEN to the token that pushes to ghcr.io}"
: "${GITHUB_ACTOR:?set GITHUB_ACTOR to the user the token belongs to}"
: "${GITHUB_SHA:?set GITHUB_SHA to the commit the image is built from}"
: "${GITHUB_STEP_SUMMARY:?set GITHUB_STEP_SUMMARY to the file that records the image}"
if [[ ! "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "GITHUB_SHA must be a full commit hash: $GITHUB_SHA" >&2
  exit 1
fi

ref="ghcr.io/zgeoff/cloud-agent-image:$GITHUB_SHA"
printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
docker tag cloud/agent-image "$ref"
if lookup=$(docker manifest inspect "$ref" 2>&1); then
  echo "$ref: already published, not replaced" >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi
if ! grep -qiE 'no such manifest|manifest unknown' <<< "$lookup"; then
  echo "cannot tell whether $ref exists: $lookup" >&2
  exit 1
fi
docker push "$ref"
echo "$ref: $(docker inspect --format '{{index .RepoDigests 0}}' "$ref")" >> "$GITHUB_STEP_SUMMARY"
