#!/usr/bin/env bats
# bats file_tags=suite:boxxy-image
# Image test for the boxxy server (images/boxxy/Dockerfile), run locally with Docker. It touches no
# cluster, no GitHub, no model and no cloud account: the server mints its read token at start from a
# stand-in for GitHub's token endpoint, on a Docker network of the case's own.
#
# It runs the image as the cluster runs it: as uid 65532, on a read-only root with a writable
# /tmp, with no capabilities, no privilege escalation, no seccomp or AppArmor profile, and an
# unmasked /proc, and its volume at /data owned by that user. Docker's default AppArmor profile
# denies the mounts bwrap makes, and a masked /proc stops bwrap mounting a fresh one; the host has
# no AppArmor, and the pod's /proc is unmasked. On an Ubuntu host, also set the sysctl
# kernel.apparmor_restrict_unprivileged_userns to 0, as the CI job does, or bwrap's user namespace
# gets no mount rights. What this proves: the server install starts on the base that
# images/boxxy/versions.env pins, opens its store on the volume and keeps it and its live version
# across a restart, puts a deployment through the deploy caller's token, so the bundler and the
# evaluator run in the image under the install's bwrap sandbox, refuses that caller anything else,
# exits 1 naming each missing variable, carries git, noslop and Codex at the agent image's pins and
# Claude Code from the agent SDK, and runs bwrap as its user. What it does not prove: k3s, the pod's own user namespace, an agent
# session, a review or a merge.
#
# images/boxxy/run-image-tests.sh builds the image under a tag that carries a random per-run id,
# sets BOXXY_IMAGE and BOXXY_RUN, runs this suite, and removes the image. Each case starts its own
# container on its own volume and an ephemeral loopback port, named from that id.
#
#   bash images/boxxy/run-image-tests.sh
#   CASE='restart' bash images/boxxy/run-image-tests.sh

# a case starts a chown container and the server, and waits up to 30 seconds for it to answer
export BATS_TEST_TIMEOUT=120

setup_file() {
  load '../../scripts/src/test-utils/bats/setup'
  : "${BOXXY_IMAGE:?is unset: run this through images/boxxy/run-image-tests.sh}"
  : "${BOXXY_RUN:?is unset: run this through images/boxxy/run-image-tests.sh}"
}

setup() {
  load '../../scripts/src/test-utils/bats/setup'
  load '../../scripts/src/test-utils/shell/wait-for.sh'
  load '../../scripts/src/test-utils/shell/start-stub-github-token-api.sh'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  tree="$BATS_TEST_TMPDIR"
  name="boxxy-image-$BOXXY_RUN-$BATS_SUITE_TEST_NUMBER"
  repo="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
  image="$BOXXY_IMAGE"
}

teardown() {
  stop_timeout_watchdog
  docker rm -f "$name" "$name-github" > /dev/null 2>&1 || true
  docker volume rm -f "$name-data" > /dev/null || true
  docker network rm "$name-net" > /dev/null 2>&1 || true
}

# made-up values for every variable the install reads, as the pod's Secret gives them
secret_env=(
  -e BOXXY_REPOS=acme/widgets
  -e BOXXY_OWNER_TOKEN=owner-token-image-test
  -e BOXXY_LEAD_AGENT_TOKEN=lead-agent-token-image-test
  -e BOXXY_DEPLOY_TOKEN=deploy-token-image-test
  -e BOXXY_GITHUB_APP_ID=424242
  -e BOXXY_GITHUB_APP_PRIVATE_KEY=app-key-image-test
  -e BOXXY_READ_APP_CLIENT_ID=Iv23liImageTestApp
  -e BOXXY_READ_APP_INSTALLATION_ID=91234567
  -e BOXXY_ATC_URL=http://127.0.0.1:9
  -e BOXXY_ATC_TOKEN=atc-token-image-test
  -e BOXXY_PEPYS_URL=http://127.0.0.1:9
  -e BOXXY_PEPYS_API_URL=http://127.0.0.1:9
  -e PEPYS_BOXXY_TOKEN=quay-ingest-token
  -e BOXXY_ATC_SKILLS_ROOT=/var/lib/boxxy-skills
  -e CLAUDE_CODE_OAUTH_TOKEN=claude-token-image-test
  -e NOSLOP_GITHUB_APP_ID=737373
  -e NOSLOP_GITHUB_APP_PRIVATE_KEY=noslop-key-image-test
  -e NOSLOP_GITHUB_APP_INSTALLATION_ID=818181
  -e BOXXY_IMP_AUDIENCE=boxxy.imp.example
  -e 'BOXXY_IMP_ISSUERS=[{"issuer":"imp-host-test","keys":[{"kty":"EC","crv":"P-256","x":"u8_A6Vi8NHgjsucmVwap6IwFZp9gweACQbkU7iN00c8","y":"QhpnP2KkHisKTOuBf4nBY3chK5MuQvPvy4nXa6qmBlE","kid":"imp-host-test-key-1","alg":"ES256","use":"sig"}],"retire":[]}]'
  -e 'BOXXY_IMP_CALLERS=[]'
)

# create_volume <name>: a volume owned by the image's nonroot uid, as the pod's fsGroup leaves it
create_volume() {
  docker volume create "$1-data" > /dev/null
  docker run --rm --user 0 --entrypoint chown -v "$1-data:/data" "$image" 65532:65532 /data
}

# call_rpc <port> <token> <procedure> <body file>: one oRPC call as the CLI sends it; prints the
# HTTP status, a space, then the body
call_rpc() {
  printf 'Authorization: Bearer %s\n' "$2" > "$tree/auth.headers"
  curl -q --noproxy '*' -sS -o "$tree/answer" -w '%{http_code}' -X POST \
    -H "@$tree/auth.headers" -H 'Content-Type: application/json' --data-binary "@$4" \
    "http://127.0.0.1:$1/rpc/$3"
  printf ' %s' "$(cat "$tree/answer")"
}

# require_put_passed <answer>: the server's log holds why the evaluator's sandbox stopped
require_put_passed() {
  [ "${1%% *}" = 200 ] && return 0
  fail "versions.put answered: $1
$(docker logs "$name" 2>&1 | tail -20)"
}

# wait_until_serving <name> <tree>: waits for the owner's item list to answer 200, then writes the
# loopback port to <tree>/port
wait_until_serving() {
  local port
  port="$(docker port "$1" 8090/tcp)"
  port="${port##*:}"
  echo '{"json":{}}' > "$2/empty.json"
  printf 'Authorization: Bearer %s\n' owner-token-image-test > "$2/owner.headers"
  if ! wait_for 30 "$1 to answer an item list" \
    sh -c "call_status=\$(curl -q --noproxy '*' -s -o /dev/null -w '%{http_code}' -X POST \
      -H @$2/owner.headers -H 'Content-Type: application/json' \
      --data-binary @$2/empty.json http://127.0.0.1:$port/rpc/item/list); test \"\$call_status\" = 200"; then
    docker logs "$1" 2>&1 | tail -20 >&2
    return 1
  fi
  echo "$port" > "$2/port"
}

# What every case but the missing-variable one needs: the server on its volume, as the pod runs it,
# with a made-up read App key, and the stand-in for GitHub's token endpoint on the case's network.
setup_test() {
  create_volume "$name"
  mkdir "$tree/github"
  start_stub_github_token_api "$tree/github" "$name-net" "$name-github" "$image"
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$tree/read-app.pem" 2> /dev/null
  docker run -d --name "$name" --read-only --tmpfs /tmp:uid=65532,gid=65532 --cap-drop ALL \
    --security-opt no-new-privileges --security-opt seccomp=unconfined \
    --security-opt apparmor=unconfined --security-opt systempaths=unconfined -v "$name-data:/data" \
    --network "$name-net" -v "$tree/github/ca.pem:/certs/github-ca.pem:ro" \
    -e NODE_EXTRA_CA_CERTS=/certs/github-ca.pem \
    -e BOXXY_READ_APP_PRIVATE_KEY="$(cat "$tree/read-app.pem")" \
    -p 127.0.0.1::8090 "${secret_env[@]}" \
    "$image" > /dev/null
  wait_until_serving "$name" "$tree"
}

# write_put <file>: a versions.put input of a deployment shaped as hq's, whose agent recipe stays
# within the boxxy agent's tools
write_put() {
  (cd "$repo/deploy/boxxy" && bun -e "
    import { buildMockDeploymentFiles } from './src/test-utils/build-mock-deployment-files.ts';
    const files = buildMockDeploymentFiles(['Read', 'Bash', 'Edit']);
    await Bun.write('$1', JSON.stringify({ json: { commit: 'c0ffee', files } }));
  ")
}

@test "it puts a deployment through the deploy caller's token" {
  local answer
  setup_test
  write_put "$tree/put.json"

  answer="$(call_rpc "$(cat "$tree/port")" deploy-token-image-test versions/put "$tree/put.json")"

  require_put_passed "$answer"
  assert_equal "$(jq -r '.json.manifest.recipes | map(.name) | sort | join(" ")' "$tree/answer")" \
    'build-v1 merge-v1 paths-v1 review-v1'
}

@test "it refuses the deploy caller an item list" {
  local answer
  setup_test

  answer="$(call_rpc "$(cat "$tree/port")" deploy-token-image-test item/list "$tree/empty.json")"

  assert_equal "$answer" '400 {"json":{"defined":true,"code":"call_refused","message":"the deploy caller may call only versions.put","data":{"next":"boxxy --help","family":"refused"}}}'
}

@test "it keeps its store and its live version across a restart" {
  local before after answer
  setup_test
  write_put "$tree/put.json"
  answer="$(call_rpc "$(cat "$tree/port")" deploy-token-image-test versions/put "$tree/put.json")"
  require_put_passed "$answer"
  answer=''
  echo '{"json":{"type":"chore","key":"tidy-the-readme","title":"Tidy the README","fields":{"repo":"acme/widgets"}}}' > "$tree/file.json"
  before="$(docker run --rm --entrypoint stat -v "$name-data:/data" "$image" -c %i /data/store.db)"

  docker restart "$name" > /dev/null
  wait_until_serving "$name" "$tree"
  after="$(docker run --rm --entrypoint stat -v "$name-data:/data" "$image" -c %i /data/store.db)"
  # the server puts its kept version again once it listens, so a filing can beat that put
  wait_for 30 "$name to file an item" sh -c \
    "curl -q --noproxy '*' -s -o /dev/null -w '%{http_code}' -X POST -H @$tree/owner.headers \
      -H 'Content-Type: application/json' --data-binary @$tree/file.json \
      http://127.0.0.1:$(cat "$tree/port")/rpc/item/file | grep -qx 200" || answer=unfiled

  # the server logs a refused replay of its kept version, which leaves it nothing to file against
  assert_equal "$after ${answer:-filed}" "$before filed" ||
    fail "$(docker logs "$name" 2>&1 | tail -20)"
}

@test "it exits 1 and names each missing variable" {
  local status=0
  create_volume "$name"

  docker run --name "$name" --read-only --tmpfs /tmp:uid=65532,gid=65532 --cap-drop ALL \
    --security-opt no-new-privileges -v "$name-data:/data" -e BOXXY_REPOS=acme/widgets \
    "$image" > "$tree/out" 2> "$tree/err" || status=$?

  assert_equal "$status" 1
  diff /dev/null "$tree/out"
  diff - "$tree/err" <<< "the boxxy server can't start without these variables, which are missing or empty: BOXXY_OWNER_TOKEN, BOXXY_LEAD_AGENT_TOKEN, BOXXY_DEPLOY_TOKEN, BOXXY_GITHUB_APP_ID, BOXXY_GITHUB_APP_PRIVATE_KEY, BOXXY_READ_APP_CLIENT_ID, BOXXY_READ_APP_INSTALLATION_ID, BOXXY_READ_APP_PRIVATE_KEY, BOXXY_ATC_URL, BOXXY_ATC_TOKEN, BOXXY_PEPYS_URL, BOXXY_PEPYS_API_URL, PEPYS_BOXXY_TOKEN, BOXXY_ATC_SKILLS_ROOT, CLAUDE_CODE_OAUTH_TOKEN, NOSLOP_GITHUB_APP_ID, NOSLOP_GITHUB_APP_PRIVATE_KEY, NOSLOP_GITHUB_APP_INSTALLATION_ID, BOXXY_IMP_AUDIENCE, BOXXY_IMP_ISSUERS, BOXXY_IMP_CALLERS"
}

@test "it carries git, and noslop and Codex at the agent image's pins" {
  local noslop codex
  noslop="$(jq -r '.dependencies["@noslop/cli"]' "$repo/images/agent/noslop/package.json")"
  codex="$(sed -n 's/^ARG CODEX_VERSION=//p' "$repo/images/agent/Dockerfile")"

  run -0 --separate-stderr docker run --rm --read-only --tmpfs /tmp:uid=65532,gid=65532 \
    --cap-drop ALL --security-opt no-new-privileges --entrypoint sh "$image" \
    -c 'git --version > /dev/null && noslop --version && codex --version'

  assert_output "$noslop
codex-cli $codex"
}

@test "it carries Claude Code on its PATH for noslop" {
  run -0 --separate-stderr docker run --rm --read-only --tmpfs /tmp:uid=65532,gid=65532 \
    --cap-drop ALL --security-opt no-new-privileges --entrypoint sh "$image" \
    -c 'claude --version'

  assert_output --regexp '^[0-9]+\.[0-9]+\.[0-9]+ \(Claude Code\)$'
}

@test "it runs bwrap as its user" {
  run -0 --separate-stderr docker run --rm --read-only --tmpfs /tmp:uid=65532,gid=65532 \
    --cap-drop ALL --security-opt no-new-privileges --entrypoint sh "$image" \
    -c 'id -u && bwrap --version'

  assert_output --regexp $'^65532\nbubblewrap [0-9]+\\.[0-9]+\\.[0-9]+$'
}
