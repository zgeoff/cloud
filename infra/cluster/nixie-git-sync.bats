#!/usr/bin/env bats
# bats file_tags=suite:alert-rules
# Test for nixie's git-sync container in its real engine: the pinned git-sync image runs with the
# env, the port and the readiness probe that the pinned @heynixie/pulumi-k8s release builds, as
# production runs it, and syncs a local origin in the case tree in place of GitHub. A sync every
# 1 s stands in for production's 60 s, and the SSH settings drop out because a file origin needs
# none. Each case checks that git-sync keeps running, what its readiness probe answers, and the sync
# counters that NixieDefinitionsStale reads (infra/observability/nixie-definitions-alert.bats).
#
#   bash scripts/run-bats.sh alert-rules
#   CASE='origin goes away' bash scripts/run-bats.sh alert-rules

# a case waits for git-sync's syncs, and the first one pulls the image on a cold cache
export BATS_TEST_TIMEOUT=240

setup_file() {
  load '../../scripts/src/test-utils/bats/setup'
}

setup() {
  load '../../scripts/src/test-utils/bats/setup'
  load '../../scripts/src/test-utils/shell/wait-for.sh'
  load '../../scripts/src/test-utils/shell/has-metric.sh'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  repo="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
  tree="$BATS_TEST_TMPDIR"
  run_id="$(od -An -N4 -tx4 /dev/urandom | tr -d ' ')"
}

# setup_test <tree>: git-sync's image, env, port and probe path as the pinned kit registers them
setup_test() {
  mkdir -p "$1/config" "$1/srv"
  (cd "$repo/infra" && TREE="$1" bun -e "
    import { createNixie } from '@heynixie/pulumi-k8s';
    import { runtime } from '@pulumi/pulumi';
    import { buildStubResourceMocks } from './src/test-utils/build-stub-resource-mocks.ts';
    const tree = process.env.TREE ?? '';
    const stub = buildStubResourceMocks();
    await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');
    createNixie('nixie', { namespace: 'nixie', image: 'nixie', config: '', secretsFile: '', ageKey: 'age', definitions: { repository: 'zgeoff/nixie-definitions', ref: 'live', deployKey: 'key' }, storageClassName: 'local-path-retain', web: { image: 'web' } });
    await stub.whenRegistered('kubernetes:apps/v1:Deployment::nixie-web');
    const spec = stub.inputs.get('kubernetes:apps/v1:StatefulSet::nixie').spec;
    const gitSync = spec.template.spec.containers.find((container) => container.name === 'git-sync');
    const overrides = { GITSYNC_REPO: 'file:///srv/origin.git', GITSYNC_ROOT: '/git', GITSYNC_PERIOD: '1s' };
    const env = gitSync.env.filter((entry) => !entry.name.startsWith('GITSYNC_SSH')).map((entry) => entry.name + '=' + (overrides[entry.name] ?? entry.value));
    const port = gitSync.ports.find((candidate) => candidate.name === gitSync.readinessProbe.httpGet.port);
    await Bun.write(tree + '/config/env.list', env.join('\n') + '\n');
    await Bun.write(tree + '/config/image', gitSync.image);
    await Bun.write(tree + '/config/port', String(port.containerPort));
    await Bun.write(tree + '/config/probe-path', gitSync.readinessProbe.httpGet.path);
  ")
}

# create_origin <tree>: a bare origin with one commit on live, readable by git-sync's user
create_origin() {
  local git=(env GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 git)
  "${git[@]}" init -q --bare -b live "$1/srv/origin.git"
  "${git[@]}" -C "$1/srv/origin.git" config maintenance.auto false
  "${git[@]}" init -q -b live "$1/work"
  "${git[@]}" -C "$1/work" config maintenance.auto false
  "${git[@]}" -C "$1/work" -c user.name=Builder -c user.email=builder@example.invalid commit -q --allow-empty -m 'first definitions'
  "${git[@]}" -C "$1/work" push -q "$1/srv/origin.git" live
  chmod -R a+rX "$1/srv"
}

# start_git_sync <tree>: git-sync as production runs it, as uid 65533 on a read-only root with no
# capabilities, with its HTTP port published on a loopback port; sets the globals container and url
start_git_sync() {
  local port
  port="$(cat "$1/config/port")"
  container="nixie-git-sync-$run_id-$BASHPID"
  docker pull -q "$(cat "$1/config/image")" > /dev/null
  docker run -d --name "$container" --user 65533:65533 --read-only --cap-drop ALL \
    --security-opt no-new-privileges --env-file "$1/config/env.list" -p "127.0.0.1::$port" \
    -v "$1/srv:/srv:ro" --tmpfs /git:uid=65533,gid=65533 --tmpfs /tmp:uid=65533,gid=65533 \
    "$(cat "$1/config/image")" > /dev/null
  url="http://$(docker port "$container" "$port" | head -n 1)"
}

# has_failed_once_or_stopped: git-sync counts a failed sync, or its container is no longer
# running, so a git-sync that exits on the failure fails the case at its state, not at a timeout
has_failed_once_or_stopped() {
  has_metric "$url" '^git_sync_count_total{status="error"} [1-9]' ||
    [ "$(docker inspect -f '{{.State.Running}}' "$container")" = false ]
}

# the status git-sync's readiness probe answers
read_probe_status() {
  curl -s -o /dev/null -w '%{http_code}' "$url$(cat "$tree/config/probe-path")"
}

# the number of log lines of the first failed sync's retry
count_first_retry_lines() {
  docker logs "$container" 2>&1 | grep -c '"msg":"error syncing repo, will retry".*"failCount":1}$'
}

# each step safe when the case stopped before it
teardown() {
  stop_timeout_watchdog
  if [ -n "${container:-}" ]; then docker rm -f "$container" > /dev/null 2>&1 || true; fi
}

@test "it keeps git sync running and ready and counts the failed sync after its origin goes away" {
  setup_test "$tree"
  create_origin "$tree"
  start_git_sync "$tree"
  wait_for 60 "git-sync's first good sync" has_metric "$url" '^git_sync_count_total{status="success"} 1$'

  mv "$tree/srv/origin.git" "$tree/srv/gone.git"
  wait_for 60 "git-sync's first failed sync" has_failed_once_or_stopped

  run -0 docker inspect -f '{{.State.Status}}' "$container"
  assert_output running
  run -0 read_probe_status
  assert_output 200
  run -0 count_first_retry_lines
  assert_output 1
}

@test "it holds git sync unready and running until its first good sync" {
  setup_test "$tree"
  start_git_sync "$tree"
  wait_for 60 "git-sync's first failed sync" has_failed_once_or_stopped

  run -0 docker inspect -f '{{.State.Status}}' "$container"
  assert_output running
  run -0 read_probe_status
  assert_output 503
}
