#!/usr/bin/env bats
# bats file_tags=suite:boxxy-image
# Test for start-stub-github-token-api.sh: the stand-in for GitHub's installation token endpoint
# answers a container on its network at api.github.com over HTTPS, mints numbered tokens that
# expire an hour later, and fails closed on every other request. It runs the boxxy image's bun, so
# it runs with the boxxy image suite:
#
#   bash images/boxxy/run-image-tests.sh

setup_file() {
  load '../bats/setup'
  : "${BOXXY_IMAGE:?is unset: run this through images/boxxy/run-image-tests.sh}"
  : "${BOXXY_RUN:?is unset: run this through images/boxxy/run-image-tests.sh}"
}

setup() {
  load '../bats/setup'
  load 'start-stub-github-token-api.sh'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  tree="$BATS_TEST_TMPDIR"
  name="stub-github-token-api-$BOXXY_RUN-$BATS_SUITE_TEST_NUMBER"
}

teardown() {
  stop_timeout_watchdog
  docker rm -f "$name" "$name-client" > /dev/null 2>&1 || true
  docker network rm "$name-net" > /dev/null 2>&1 || true
}

setup_test() {
  mkdir "$tree/stub"
  start_stub_github_token_api "$tree/stub" "$name-net" "$name" "$BOXXY_IMAGE"
}

# call_stub <method> <path>: one request from a client container on the stand-in's network that
# trusts its certificate; prints the status, a space, then the body
call_stub() {
  docker run --rm --name "$name-client" --network "$name-net" --read-only \
    -v "$tree/stub/ca.pem:/certs/ca.pem:ro" -e NODE_EXTRA_CA_CERTS=/certs/ca.pem \
    --entrypoint bun "$BOXXY_IMAGE" -e "
      const response = await fetch('https://api.github.com$2', { method: '$1' });
      console.log(response.status + ' ' + (await response.text()));
    "
}

@test "it mints a numbered token that expires an hour later for an installation" {
  local first second expires
  setup_test

  first="$(call_stub POST /app/installations/91234567/access_tokens)"
  second="$(call_stub POST /app/installations/91234567/access_tokens)"

  expires="$(jq -r .expires_at <<< "${second#201 }")"
  assert_equal "$(jq -c .token <<< "${first#201 }") $(jq -c .token <<< "${second#201 }")" \
    '"ghs_stubImage1" "ghs_stubImage2"'
  assert_equal "${first%% *} ${second%% *}" '201 201'
  # within a minute of an hour from now, so a slow client still passes
  [ "$(($(date -d "$expires" +%s) - $(date +%s)))" -gt 3540 ]
}

@test "it fails closed on any other request and logs each request" {
  local answer
  setup_test

  answer="$(call_stub GET /repos/acme/widgets)"

  assert_equal "$answer" '500 {"message":"stub-github-token-api answers no other request"}'
  assert_equal "$(docker logs "$name" 2>&1)" 'listening
GET /repos/acme/widgets 500'
}
