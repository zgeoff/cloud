#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Hermetic test for switch-geoffcloud.sh: a switch warns and goes on when its atc daemon pin
# differs in atc major from a running atc gateway pod's image, when the running nixie's imp client
# refuses its impd, before the build or before the activation, when its impd stores a secret kind
# its atc daemon pin lacks, when its dry-activate would stop or restart k3s, and when one of those
# checks cannot read what it compares. It never follows a failed build, activates the exact store
# path the build printed, built from the checked commit, records that commit beside the path on
# the host before the activation, and fails when nixie is not ready after it, when impd reports a
# bad artifact, or when the host reserved fewer hugetlb pages than its system configures, and in
# the pool's window (--stop-ordinary-page-imps) stops each imp on 4 KiB pages in its stop order.
# Only a switch that passes every check after the activation moves origin's deployed/host tag to
# the switched commit, and one whose push origin refuses fails with the command that moves the tag.
# Each case that switches commits its own nixos/packages/atc.nix and imp-host pin. gh serves the
# nixie release's bun.lock and the impd and atc sources that hold their secret kinds, and the fake
# clock stands in for the readiness check's pause. It touches no host and runs no Nix: gh replays
# recorded answers (create-stub-gh.sh), the bun.lock and the kind sources from setup_test, and
# docker and ssh are stand-ins from scripts/src/test-utils/shell that log their argv as JSON lines
# (two cases hand them to the real docker and ssh, to fail on a missing daemon socket and a refused
# loopback port), and each case runs the script in its own temporary clone with its own origin,
# under `env -i` with only the variables it sets. Each case compares the script's whole stdout,
# stderr and call log, masking only the snapshot's temporary path.
#
#   bash scripts/run-bats.sh
#   CASE='unknown argument' bash scripts/run-bats.sh   # the cases whose title holds it

# shellcheck disable=SC2030,SC2031 # the docker socket case moves its own tree under /tmp

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  load 'src/test-utils/shell/create-stub-clock.sh'
  load 'src/test-utils/shell/create-stub-nix-docker.sh'
  load 'src/test-utils/shell/create-stub-nixos-ssh.sh'
  load 'src/test-utils/shell/create-stub-racing-git.sh'
  load 'src/test-utils/shell/create-stub-gh.sh'
  load 'src/test-utils/shell/create-stub-remote-tools.sh'
  load 'src/test-utils/shell/require-remote-tool-stubs.sh'
  load 'nix-image.sh'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  recordings="$(cd "$BATS_TEST_DIRNAME/../scripts/src/test-utils/shell/gh-recordings" && pwd)"
  # The suite's own git calls (the arrange steps, outside `env -i`) read no repository,
  # user or system setting from the caller's environment, and commit as a fixed identity.
  while read -r name; do unset "$name"; done < <(compgen -e GIT_)
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME=test GIT_COMMITTER_NAME=test \
    GIT_AUTHOR_EMAIL=test@example.invalid GIT_COMMITTER_EMAIL=test@example.invalid
  # the imp-host pin each case that switches commits, the impd that the nixie stand-in's client speaks
  imp_host_pin='    image = "ghcr.io/zgeoff/imp-host:3.4.0@sha256:7f3e9c1a5b2d4e6f8a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f";'
  # the call check-nixie-impd-major.sh makes for the running nixie's lock, and nixie's ready report
  nixie_lock_call='["gh","api","-H","Accept: application/vnd.github.raw","repos/zgeoff/nixie/contents/bun.lock?ref=v0.31.4"]'
  nixie_ready_call='["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]'
  nixie_ready='{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}'
  # the calls check-atc-secret-kinds.sh makes for impd 3.4.0's stored kinds and atc 2.26.2's accepted
  # kinds, and the line it prints, from the recordings setup_test serves for them
  kinds_calls='["gh","api","-H","Accept: application/vnd.github.raw","repos/zgeoff/impz/contents/packages/api/src/schemas/secret-schema.ts?ref=v3.4.0"]
["gh","api","-H","Accept: application/vnd.github.raw","repos/zgeoff/atc/contents/packages/plugin-api/src/credentials/credential-broker.ts?ref=%40zgeoff/atc%402.26.2"]'
  kinds_line='== impd 3.4.0 stores the secret kinds github, anthropic, npm, custom, oauth, which atc 2.26.2 accepts'
  # the info report check-impd-artifacts.sh reads after nixie reports ready
  images_call='["ssh","-o","BatchMode=yes","root@geoffcloud","podman exec imp-host impz info --json"]'
  # the imp listing and the page-size loop stop-ordinary-page-imps.sh runs in the pool's window
  imps_call='["ssh","-o","BatchMode=yes","root@geoffcloud","podman exec imp-host impz ls --json --builders"]'
  # shellcheck disable=SC2016 # $d, $s and $v are the remote shell's variables, as the call log records them
  pages_call='["ssh","-o","BatchMode=yes","root@geoffcloud","podman exec imp-host sh -c '"'"'cd /var/lib/imp/imps && for d in *; do s=4K; v=4K; grep -qs \"\\\"hugePages\\\": \\\"2M\\\"\" \"$d/snapshot/meta.json\" && s=2M; grep -qs \"\\\"hugePages\\\": \\\"2M\\\"\" \"$d/vm.json\" && v=2M; echo \"$d $s $v\"; done'"'"'"]'
  # the pool query check-hugetlb-pool.sh runs after the image check
  pool_call='["ssh","-o","BatchMode=yes","root@geoffcloud","sysctl -n vm.nr_hugepages; sed -n '"'"'s/^vm\\.nr_hugepages=//p'"'"' /etc/sysctl.d/60-nixos.conf"]'
  # the dry-activate of the built system on root@geoffcloud, which every switch that copies runs
  dry_activate_call='["ssh","-o","BatchMode=yes","root@geoffcloud","NIXOS_INSTALL_BOOTLOADER=0 systemd-run -E LOCALE_ARCHIVE     -E NIXOS_INSTALL_BOOTLOADER -E NIXOS_NO_CHECK --collect --no-ask-password --wait --pipe --quiet     --service-type=exec --unit=switch-geoffcloud-dry-activate '"'"'/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test/bin/switch-to-configuration'"'"'     dry-activate"]'
  tree="$BATS_TEST_TMPDIR"
}

# activate_call <commit> [<host> [<expected commit> [<system>]]]: the activation call that the ssh
# stand-in logs, for the host, which is root@geoffcloud by default, with the commit that origin's
# deployed/host tag named when the switch started, none by default, and the system, the built one by
# default. The script is on stdin, not in the call.
activate_call() {
  local built="${4:-/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test}"
  remote_call "${2:-root@geoffcloud}" "$built" "$1" "${3:-}"
}

# rollback_call <commit> [<host>]: the rollback call that the ssh stand-in logs after the switch to
# the built system for the commit failed, on root@geoffcloud by default
rollback_call() {
  remote_call "${2:-root@geoffcloud}" --roll-back \
    /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test "$1"
}

# remote_call <host> <argument>…: the systemd-run of activate-system.sh with the arguments, each
# quoted as printf %q quotes it
remote_call() {
  local host="$1" args
  shift
  args="$(printf '%q ' "$@")"
  jq -cn --arg command "script=\"\$(cat)\"; since=\"\$(date +%s)\"; NIXOS_INSTALL_BOOTLOADER=0 systemd-run -E PATH -E LOCALE_ARCHIVE -E NIXOS_INSTALL_BOOTLOADER -E NIXOS_NO_CHECK --collect --no-ask-password --wait --quiet --service-type=exec --unit=switch-geoffcloud -p OnFailure=switch-geoffcloud-alert.service bash -c \"\$script\" activate-system $args; status=\$?; journalctl --sync; journalctl -q -o cat --since \"@\$since\" _SYSTEMD_UNIT=switch-geoffcloud.service >&2; exit \"\$status\"" --arg host "$host" \
    '["ssh","-o","BatchMode=yes",$host,$command]'
}

# check_calls [<host>]: the calls of the health checks the switch runs before and after the
# activation, on root@geoffcloud by default
check_calls() {
  local host="${1:-root@geoffcloud}"
  jq -cn --arg host "$host" '
    ["ssh","-o","BatchMode=yes",$host,"k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"],
    ["ssh","-o","BatchMode=yes",$host,"podman exec imp-host impz info --json"],
    ["ssh","-o","BatchMode=yes",$host,"sysctl -n vm.nr_hugepages; sed -n '"'"'s/^vm\\.nr_hugepages=//p'"'"' /etc/sysctl.d/60-nixos.conf"]'
}

teardown() {
  stop_timeout_watchdog
  if [ -n "${socket_tree:-}" ]; then rm -rf "$socket_tree" || true; fi
}

# Boot data every case needs: a clone of a bare origin whose main holds one empty commit,
# the script under test and the pin it reads copied into the clone untracked (they run from
# there, and the check and the build ignore untracked files), and the docker, ssh and gh stand-ins
# (scripts/src/test-utils/shell/create-stub-nix-docker.sh, scripts/src/test-utils/shell/create-stub-nixos-ssh.sh,
# scripts/src/test-utils/shell/create-stub-gh.sh), which log each call's argv as a JSON line to the one
# call log, <tree>/calls, and end with exit 97 on a call they do not know;
# fail-closed stand-ins for scp, sftp, rsync and tailscale; and a guard that ends the case
# unless every remote tool resolves to a stand-in, so no call reaches a real host.
setup_test() {
  local tree="$1"
  mkdir -p "$tree/bin" "$tree/clock" "$tree/home" "$tree/tmp"
  : > "$tree/calls"
  create_stub_clock "$tree/clock"
  create_stub_nix_docker "$tree/bin"
  create_stub_nixos_ssh "$tree/bin"
  create_stub_gh "$tree/bin" "$tree/calls" "$tree/gh-responses"
  # boot data: the running nixie's bun.lock holds imp-client 3.2.1, and impd 3.4.0's secret schema
  # and atc 2.26.2's broker kinds are impd 4.2.4's and atc 7.3.0's, which accept each other
  jq -cn --argjson argv "$nixie_lock_call" --arg lock "$recordings/nixie-bun-lock-imp-client-3.2.1.lock" \
    '{argv: $argv, stdout_file: $lock}' > "$tree/gh-responses"
  jq -c --arg schema "$recordings/impz-secret-schema-4.2.4.txt" \
    --arg broker "$recordings/atc-credential-broker-7.3.0.txt" \
    '[{argv: .[0], stdout_file: $schema}, {argv: .[1], stdout_file: $broker}][]' \
    <<< "[$(paste -sd, - <<< "$kinds_calls")]" >> "$tree/gh-responses"
  create_stub_remote_tools "$tree/bin" "$tree/calls" scp sftp rsync tailscale
  require_remote_tool_stubs "$tree/bin"
  git init -q --bare -b main "$tree/origin.git"
  git clone -q "$tree/origin.git" "$tree/clone" 2> /dev/null
  # no auto maintenance: a commit's, a fetch's or a push's detached repack could still write into
  # a repository while bats removes the case tree
  git -C "$tree/origin.git" config maintenance.auto false
  git -C "$tree/clone" config maintenance.auto false
  git -C "$tree/clone" commit -q --allow-empty -m init
  git -C "$tree/clone" push -q origin main
  mkdir -p "$tree/clone/scripts/host"
  cp "$BATS_TEST_DIRNAME/host/activate-system.sh" "$BATS_TEST_DIRNAME/host/read-system-manifest.sh" \
    "$tree/clone/scripts/host/"
  cp "$BATS_TEST_DIRNAME/check-switch-sources.sh" "$tree/clone/scripts/"
  cp "$BATS_TEST_DIRNAME/switch-geoffcloud.sh" "$BATS_TEST_DIRNAME/nix-image.sh" \
    "$BATS_TEST_DIRNAME/check-atc-gateway-skew.sh" "$BATS_TEST_DIRNAME/check-nixie-impd-major.sh" \
    "$BATS_TEST_DIRNAME/check-nixie-ready.sh" "$BATS_TEST_DIRNAME/check-k3s-restart.sh" \
    "$BATS_TEST_DIRNAME/check-atc-secret-kinds.sh" "$BATS_TEST_DIRNAME/check-impd-artifacts.sh" \
    "$BATS_TEST_DIRNAME/check-hugetlb-pool.sh" "$BATS_TEST_DIRNAME/stop-ordinary-page-imps.sh" \
    "$tree/clone/scripts/"
}

@test "it activates the store path its build printed" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages"
  echo committed > "$tree/clone/nixos/marker"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/marker nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm marker
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  refute_stderr
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
  find "$tree/build-saw" -type f -printf '%P\n' > "$tree/build-saw-found"
  sort "$tree/build-saw-found" > "$tree/build-saw-files"
  run -0 diff - "$tree/build-saw-files" << 'EOF'
nixos/hosts/geoffcloud/configuration.nix
nixos/marker
nixos/packages/atc.nix
EOF
  run -0 diff - "$tree/build-saw/nixos/marker" <<< committed
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$commit"
}

@test "it moves deployed host from an earlier commit to the switched one" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  refute_stderr
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$commit"
}

@test "it fails naming the command that moves deployed host when origin refuses the tag" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  # a pre-receive hook that refuses every tag, as a ruleset on tags would
  mkdir -p "$tree/origin.git/hooks"
  cat > "$tree/origin.git/hooks/pre-receive" << 'EOF'
#!/bin/sh
while read -r _ _ ref; do case "$ref" in refs/tags/*) exit 1 ;; esac; done
EOF
  chmod +x "$tree/origin.git/hooks/pre-receive"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
To $tree/origin.git
 ! [remote rejected] $commit -> deployed/host (pre-receive hook declined)
error: failed to push some refs to '$tree/origin.git'
root@geoffcloud runs ${commit:0:7}, but deployed/host did not move from $earlier; check that no newer switch moved it, then move it with \`git push --force origin $commit:refs/tags/deployed/host\`
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
EOF

  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$earlier"
}

# The ssh stand-in answers the activation by its text, so this case runs the remote command itself
# under bash, with stand-ins for systemd-run, journalctl and date on PATH.
@test "it sends a remote activation that prints the unit's journal and exits with the unit's status" {
  setup_test "$tree"
  mkdir -p "$tree/remote"
  # each stand-in logs its name and each argument in brackets, so an empty argument shows
  cat > "$tree/remote/systemd-run" << 'EOF'
#!/usr/bin/env bash
{ printf 'systemd-run'; printf ' [%s]' "$@"; echo; } >> "$REMOTE_LOG"
exit 4
EOF
  cat > "$tree/remote/journalctl" << 'EOF'
#!/usr/bin/env bash
{ printf 'journalctl'; printf ' [%s]' "$@"; echo; } >> "$REMOTE_LOG"
if [ "$1" = -q ]; then echo 'warning: the following units failed: alloy.service'; fi
EOF
  printf '#!/usr/bin/env bash\necho 1700000000\n' > "$tree/remote/date"
  chmod +x "$tree/remote/systemd-run" "$tree/remote/journalctl" "$tree/remote/date"
  jq -r '.[4]' <<< "$(activate_call abc)" > "$tree/remote/command"

  run -4 --separate-stderr env -i PATH="$tree/remote:/usr/bin:/bin" REMOTE_LOG="$tree/remote/calls" \
    bash -c "$(cat "$tree/remote/command")" <<< "echo activate"

  refute_output
  assert_stderr 'warning: the following units failed: alloy.service'
  run -0 diff - "$tree/remote/calls" << 'EOF'
systemd-run [-E] [PATH] [-E] [LOCALE_ARCHIVE] [-E] [NIXOS_INSTALL_BOOTLOADER] [-E] [NIXOS_NO_CHECK] [--collect] [--no-ask-password] [--wait] [--quiet] [--service-type=exec] [--unit=switch-geoffcloud] [-p] [OnFailure=switch-geoffcloud-alert.service] [bash] [-c] [echo activate] [activate-system] [/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test] [abc] []
journalctl [--sync]
journalctl [-q] [-o] [cat] [--since] [@1700000000] [_SYSTEMD_UNIT=switch-geoffcloud.service]
EOF
}

@test "it hands the host's lock the commit deployed host named before the build" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  refute_stderr
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF
  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit" root@geoffcloud "$earlier")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
$nixie_ready_call
$images_call
$pool_call
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$commit"
}

@test "it fails with the host's refusal and how to get past it when the host records another commit" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -70 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_ACTIVATE_REFUSED=70 bash scripts/switch-geoffcloud.sh

  assert_stderr - << 'EOF'
refused: the host rejected the switch
the host records another commit for its running system than deployed/host; when the host runs the tag's commit, record it, or move the tag to the commit the host records, then switch again (docs/runbooks/host-switches.md)
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
EOF
  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit" root@geoffcloud "$earlier")
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$earlier"
}

@test "it leaves a tag that a newer switch moved during the activation, and fails" {
  local commit earlier newer
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" commit -q --allow-empty -m 'a newer commit that a switch-host run switched'
  newer="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$newer:refs/heads/newer"
  git -C "$tree/clone" reset -q --hard "$commit"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_ACTIVATE_MOVES_TAG="$tree/origin.git $newer" bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
To $tree/origin.git
 ! [rejected]        $commit -> deployed/host (stale info)
error: failed to push some refs to '$tree/origin.git'
root@geoffcloud runs ${commit:0:7}, but deployed/host did not move from $earlier; check that no newer switch moved it, then move it with \`git push --force origin $commit:refs/tags/deployed/host\`
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
EOF
  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit" root@geoffcloud "$earlier")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
$nixie_ready_call
$images_call
$pool_call
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$newer"
}

@test "it prints the failed units the host reports after the switch" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_FAILED_UNITS='alloy.service loaded failed failed Alloy' \
    bash scripts/switch-geoffcloud.sh

  refute_stderr
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
alloy.service loaded failed failed Alloy
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
}

@test "it switches as before when the activation restarts other units but not k3s" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_DRY_ACTIVATE=$'would stop the following units: alloy.service\nwould activate the configuration...\nwould restart the following units: atc-daemon.service, tailscaled.service\nwould start the following units: alloy.service, k3s-images.service' \
    bash scripts/switch-geoffcloud.sh

  refute_stderr
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
}

@test "it warns and activates a build whose activation would stop k3s" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc and imp'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_DRY_ACTIVATE=$'would stop the following units: alloy.service, k3s.service\nwould activate the configuration...\nwould start the following units: alloy.service, k3s.service' \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << 'EOF'
warning: the switch interrupts k3s.service, and nixie can stay down for minutes after it; switching anyway:
would stop the following units: alloy.service, k3s.service
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$commit"
}

@test "it warns and activates when the dry activate fails" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc and imp'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_DRY_ACTIVATE_LOCKED=1 \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << 'EOF'
warning: Could not acquire lock; switching anyway
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$commit"
}

@test "it builds the checked commit when the checkout is edited during the build" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages"
  echo committed > "$tree/clone/nixos/marker"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/marker nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm marker
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_EDIT_DURING_BUILD="$tree/clone/nixos/marker" \
    bash scripts/switch-geoffcloud.sh

  refute_stderr
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
  run -0 diff - "$tree/clone/nixos/marker" <<< edited
  run -0 diff - "$tree/build-saw/nixos/marker" <<< committed
}

@test "it never builds an untracked file" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages"
  echo committed > "$tree/clone/nixos/marker"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/marker nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm marker
  git -C "$tree/clone" push -q origin main
  echo '{ }' > "$tree/clone/nixos/untracked.nix"
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  refute_stderr
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
  find "$tree/build-saw" -type f -printf '%P\n' > "$tree/build-saw-found"
  sort "$tree/build-saw-found" > "$tree/build-saw-files"
  run -0 diff - "$tree/build-saw-files" << 'EOF'
nixos/hosts/geoffcloud/configuration.nix
nixos/marker
nixos/packages/atc.nix
EOF
}

# The script reads HEAD once, while it checks; a commit landing after that check must not
# reach the build. Nothing but an interception lands it at that moment, so a git stand-in
# (scripts/src/test-utils/shell/create-stub-racing-git.sh) commits right after the check's last read
# (rev-parse origin/main) and logs that it did.
@test "it builds the checked commit when a commit lands after the check" {
  local checked
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages"
  echo committed > "$tree/clone/nixos/marker"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/marker nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm marker
  git -C "$tree/clone" push -q origin main
  checked="$(git -C "$tree/clone" rev-parse HEAD)"
  create_stub_racing_git "$tree/bin" "$(command -v git)" "$tree/clone" "$tree/calls"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  refute_stderr
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${checked:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $checked
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["git-moved-head"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$checked")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
  git -C "$tree/clone" log --format=%s -2 > "$tree/log"
  run -0 diff - "$tree/log" << 'EOF'
moved
marker
EOF
  git -C "$tree/clone" rev-parse HEAD~1 > "$tree/parent"
  run -0 diff - "$tree/parent" <<< "$checked"
  run -0 diff - "$tree/build-saw/nixos/marker" <<< committed
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$checked"
}

@test "it builds and never copies with build only" {
  local commit
  setup_test "$tree"
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh --build-only

  refute_stderr
  assert_output - << EOF
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
}

@test "it warns at both checks and switches a daemon pin a major release behind the running gateway" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc and imp'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:4.5.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << 'EOF'
warning: the switch would run atc 2.26.2 on the host, but an atc gateway pod runs atc 4.5.0, and atc changes its daemon protocol in a major release; deploy an atc-gateway 2.x image first (docs/runbooks/host-switches.md, Prepare and switch); switching anyway
warning: the switch would run atc 2.26.2 on the host, but an atc gateway pod runs atc 4.5.0, and atc changes its daemon protocol in a major release; deploy an atc-gateway 2.x image first (docs/runbooks/host-switches.md, Prepare and switch); switching anyway
EOF
  assert_output - << EOF
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$commit"
}

# a gateway rollout recreates its one pod, so for a while no gateway pod runs
@test "it warns at both checks and switches while no gateway pod runs" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc and imp'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES= \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << 'EOF'
warning: no atc gateway pod runs, so the switch cannot tell which atc it speaks; wait for its rollout (kubectl -n atc rollout status deployment atc-gateway); switching anyway
warning: no atc gateway pod runs, so the switch cannot tell which atc it speaks; wait for its rollout (kubectl -n atc rollout status deployment atc-gateway); switching anyway
EOF
  assert_output - << EOF
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$commit"
}

# The check runs again after the copy, so a gateway rollout that lands during the build or the
# copy shows before the activation (STUB_GATEWAY_LATER_IMAGES answers that check).
@test "it warns before the activation when the gateway moves to another major during the build" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc and imp'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_GATEWAY_LATER_IMAGES=ghcr.io/zgeoff/atc-gateway:4.5.0 \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << 'EOF'
warning: the switch would run atc 2.26.2 on the host, but an atc gateway pod runs atc 4.5.0, and atc changes its daemon protocol in a major release; deploy an atc-gateway 2.x image first (docs/runbooks/host-switches.md, Prepare and switch); switching anyway
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$commit"
}

@test "it warns at both checks and switches an impd major that the running nixie does not accept" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "${imp_host_pin/3.4.0/4.0.0}" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc and imp'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"
  # impd 4.0.0's schema answers as impd 4.2.4's, which atc 2.26.2 accepts
  jq -cn --argjson argv "$(head -n 1 <<< "${kinds_calls/v3.4.0/v4.0.0}")" \
    --arg schema "$recordings/impz-secret-schema-4.2.4.txt" \
    '{argv: $argv, stdout_file: $schema}' >> "$tree/gh-responses"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << 'EOF'
warning: the switch would run impd 4.0.0, but a nixie pod runs nixie 0.31.4 (imp-client 3.2.1), which accepts impd 3 only; deploy a nixie that speaks impd 4 first (docs/runbooks/host-switches.md, Prepare and switch); switching anyway
warning: the switch would run impd 4.0.0, but a nixie pod runs nixie 0.31.4 (imp-client 3.2.1), which accepts impd 3 only; deploy a nixie that speaks impd 4 first (docs/runbooks/host-switches.md, Prepare and switch); switching anyway
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 4.0.0 stores the secret kinds github, anthropic, npm, custom, oauth, which atc 2.26.2 accepts
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
["gh","api","-H","Accept: application/vnd.github.raw","repos/zgeoff/impz/contents/packages/api/src/schemas/secret-schema.ts?ref=v4.0.0"]
["gh","api","-H","Accept: application/vnd.github.raw","repos/zgeoff/atc/contents/packages/plugin-api/src/credentials/credential-broker.ts?ref=%40zgeoff/atc%402.26.2"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$commit"
}

@test "it warns at both checks and switches when gh cannot read the running nixie s lock" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc and imp'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"
  # the first line that matches answers, so the failure goes before setup_test's answer
  jq -cn --argjson argv "$nixie_lock_call" \
    '{argv: $argv, stderr: "gh: Service Unavailable (HTTP 503)\n", exit: 1}' > "$tree/gh-responses-first"
  cat "$tree/gh-responses-first" "$tree/gh-responses" > "$tree/gh-responses-both"
  mv "$tree/gh-responses-both" "$tree/gh-responses"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << 'EOF'
warning: gh: Service Unavailable (HTTP 503); switching anyway
warning: gh: Service Unavailable (HTTP 503); switching anyway
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$commit"
}

@test "it warns and switches an impd that stores a secret kind the atc pin lacks" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc and imp'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"
  # impd 3.4.0's schema answers as impd 5.0.0's, which stores `static`; the first line that
  # matches answers, so it goes before setup_test's answer
  jq -cn --argjson argv "$(head -n 1 <<< "$kinds_calls")" \
    --arg schema "$recordings/impz-secret-schema-5.0.0.txt" \
    '{argv: $argv, stdout_file: $schema}' > "$tree/gh-responses-first"
  cat "$tree/gh-responses-first" "$tree/gh-responses" > "$tree/gh-responses-both"
  mv "$tree/gh-responses-both" "$tree/gh-responses"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << 'EOF'
warning: the switch would run impd 3.4.0, which stores the secret kind static, but atc 2.26.2 on the host accepts anthropic, custom, github, npm, oauth only; pin an atc that accepts static first (nixos/packages/atc.nix); switching anyway
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$commit"
}

@test "it fails the switch naming the missing artifact, with no rollback when impd reported it before the switch too" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin imp 3.4.0'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_IMPD_INFO='{"version":"8.21.0","artifacts":{"bad":[{"id":"img-01a2","kind":"image","name":"pv-base","parts":[{"part":"disk","problem":"missing"}]}],"badCount":1}}' \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
impd's image pv-base has its disk missing
re-add each image from its reference with \`impz image add <ref> --name <name>\` (docs/runbooks/restore-geoff-cloud.md, Roll impd's database back)
impd's image pv-base has its disk missing
re-add each image from its reference with \`impz image add <ref> --name <name>\` (docs/runbooks/restore-geoff-cloud.md, Roll impd's database back)
the checks after the switch to ${commit:0:7} failed; no rollback, the checks failed before the switch too
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== root@geoffcloud configures no hugetlb pool
EOF

  tail -n 1 "$tree/calls" > "$tree/calls-last"
  run -0 diff - "$tree/calls-last" <<< "$pool_call"
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$earlier"
}

@test "it fails the switch naming both counts, with no rollback, when the hugetlb pool was short before the switch too" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin imp 3.4.0'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_HUGETLB_RESERVED=7000 STUB_HUGETLB_CONFIGURED=10240 \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
root@geoffcloud reserved 7000 of its 10240 hugetlb pages, so impd refuses each boot and wake past them; reboot the host, which reserves the whole pool early in boot, then switch again
root@geoffcloud reserved 7000 of its 10240 hugetlb pages, so impd refuses each boot and wake past them; reboot the host, which reserves the whole pool early in boot, then switch again
the checks after the switch to ${commit:0:7} failed; no rollback, the checks failed before the switch too
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
EOF

  tail -n 2 "$tree/calls" > "$tree/calls-last"
  run -0 diff - "$tree/calls-last" << EOF
$images_call
$pool_call
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$earlier"
}

@test "it stops each imp on 4 kib pages in its stop order before the activation in the pool window" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin imp 3.4.0'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_HUGETLB_RESERVED=10240 STUB_HUGETLB_CONFIGURED=10240 \
    STUB_IMPD_IMPS='[{"id":"imp_1","name":"teapot","state":"sleeping"},{"id":"imp_2","name":"anvil","state":"sleeping"}]' \
    STUB_IMPD_IMP_PAGES=$'imp_1 4K 4K\nimp_2 4K 4K' IMP_STOP_ORDER=teapot \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh --stop-ordinary-page-imps

  refute_stderr
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== stop order on root@geoffcloud: teapot, anvil
== stop teapot: its sleeping guest is on 4 KiB pages
== stop anvil: its sleeping guest is on 4 KiB pages
== stopped 2 imps; each keeps its disk and boots cold on the pool at its next use
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud reserved its whole hugetlb pool: 10240 pages
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud reserved its whole hugetlb pool: 10240 pages
== deployed/host moved to $commit
EOF

  # the stop step's calls, the activation and the pool query, in the order the switch made them
  grep -E 'impz (ls|stop)|/var/lib/imp/imps|activate-system|vm\.nr_hugepages' "$tree/calls" \
    > "$tree/calls-order"
  run -0 diff - "$tree/calls-order" << EOF
$imps_call
$pages_call
["ssh","-o","BatchMode=yes","root@geoffcloud","podman exec imp-host impz stop teapot"]
["ssh","-o","BatchMode=yes","root@geoffcloud","podman exec imp-host impz stop anvil"]
$pool_call
$(activate_call "$commit")
$pool_call
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$commit"
}

@test "it never activates and stops no imp while an image builder runs on 4 kib pages in the pool window" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin imp 3.4.0'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_IMPD_IMPS='[{"id":"imp_1","name":"teapot","state":"sleeping","kind":"user"},{"id":"imp_2","name":"imp-build-k7m2q9xw","state":"running","kind":"builder"}]' \
    STUB_IMPD_IMP_PAGES=$'imp_1 4K 4K\nimp_2 4K 4K' \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh --stop-ordinary-page-imps

  assert_stderr - << 'EOF'
image builder imp-build-k7m2q9xw: its running guest is on 4 KiB pages, and impz stop does not take a builder
wait for each build to end, then run this again
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
EOF

  # the stop step's calls, the activation and the pool query, in the order the switch made them
  grep -E 'impz (ls|stop)|/var/lib/imp/imps|activate-system|vm\.nr_hugepages' "$tree/calls" \
    > "$tree/calls-order"
  run -0 diff - "$tree/calls-order" << EOF
$imps_call
$pages_call
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$earlier"
}

@test "it stops each imp on 4 kib pages before the activation and fails with a reboot when the pool is short" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin imp 3.4.0'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_HUGETLB_RESERVED=7000 STUB_HUGETLB_CONFIGURED=10240 \
    STUB_IMPD_IMPS='[{"id":"imp_1","name":"teapot","state":"sleeping"},{"id":"imp_2","name":"anvil","state":"running"}]' \
    STUB_IMPD_IMP_PAGES=$'imp_1 4K 4K\nimp_2 4K 4K' \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh --stop-ordinary-page-imps

  assert_stderr - << EOF
root@geoffcloud reserved 7000 of its 10240 hugetlb pages, so impd refuses each boot and wake past them; reboot the host, which reserves the whole pool early in boot, then switch again
root@geoffcloud reserved 7000 of its 10240 hugetlb pages, so impd refuses each boot and wake past them; reboot the host, which reserves the whole pool early in boot, then switch again
the checks after the switch to ${commit:0:7} failed; no rollback, the checks failed before the switch too
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== stop order on root@geoffcloud: anvil, teapot
== stop anvil: its running guest is on 4 KiB pages
== stop teapot: its sleeping guest is on 4 KiB pages
== stopped 2 imps; each keeps its disk and boots cold on the pool at its next use
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
EOF

  # the stop step's calls, the activation and the pool query, in the order the switch made them
  grep -E 'impz (ls|stop)|/var/lib/imp/imps|activate-system|vm\.nr_hugepages' "$tree/calls" \
    > "$tree/calls-order"
  run -0 diff - "$tree/calls-order" << EOF
$imps_call
$pages_call
["ssh","-o","BatchMode=yes","root@geoffcloud","podman exec imp-host impz stop anvil"]
["ssh","-o","BatchMode=yes","root@geoffcloud","podman exec imp-host impz stop teapot"]
$pool_call
$(activate_call "$commit" root@geoffcloud "$earlier")
$pool_call
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$earlier"
}

@test "it rolls back to the previous system and fails when nixie is not ready after the switch" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin imp 3.4.0'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/clock:$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BROKEN_SYSTEM=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
nixie is not ready after 30 tries: imp_host: impd refused the client
== roll back root@geoffcloud from ${commit:0:7}
the checks after the switch to ${commit:0:7} failed; rolled back to ${earlier:0:7}, which passes the checks
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit" root@geoffcloud "$earlier")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
$(for _ in $(seq 1 30); do printf '%s\n' "$nixie_ready_call"; done)
$images_call
$pool_call
$(rollback_call "$commit")
$nixie_ready_call
$images_call
$pool_call
EOF
  run -0 diff - "$tree/clock/pauses" <<< "$(for _ in $(seq 1 29); do echo 10; done)"
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$earlier"
}

@test "it warns at each check and switches a commit without the atc daemon or impd pin" {
  local commit
  setup_test "$tree"
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh

  # shellcheck disable=SC2001 # a regex mask, which ${variable//search/replace} cannot express
  stderr="$(sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|g" <<< "$stderr")"
  assert_stderr - << 'EOF'
warning: SNAPSHOT/nixos/packages/atc.nix is missing, so the switch has no atc daemon pin to compare; switching anyway
warning: SNAPSHOT/nixos/hosts/geoffcloud/configuration.nix is missing, so the switch has no impd pin to compare; switching anyway
warning: SNAPSHOT/nixos/hosts/geoffcloud/configuration.nix is missing, so the switch has no pin to compare secret kinds by; switching anyway
warning: SNAPSHOT/nixos/packages/atc.nix is missing, so the switch has no atc daemon pin to compare; switching anyway
warning: SNAPSHOT/nixos/hosts/geoffcloud/configuration.nix is missing, so the switch has no impd pin to compare; switching anyway
EOF
  assert_output - << EOF
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
$images_call
$pool_call
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
}

@test "it switches the host that the environment names" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    GEOFFCLOUD_HOST=root@other.test \
    bash scripts/switch-geoffcloud.sh

  refute_stderr
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@other.test
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@other.test before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@other.test configures no hugetlb pool
== switch root@other.test
== root@other.test runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@other.test configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@other.test","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@other.test","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@other.test","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
${dry_activate_call/root@geoffcloud/root@other.test}
["ssh","-o","BatchMode=yes","root@other.test","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@other.test","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@other.test)
$(activate_call "$commit" root@other.test)
["ssh","-o","BatchMode=yes","root@other.test","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@other.test","systemctl","--failed","--no-legend","--plain"]
["ssh","-o","BatchMode=yes","root@other.test","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]
${images_call/root@geoffcloud/root@other.test}
${pool_call/root@geoffcloud/root@other.test}
EOF
}

@test "it rejects an unknown argument with its usage" {
  setup_test "$tree"

  run -2 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    bash scripts/switch-geoffcloud.sh --switch

  assert_stderr - << EOF
usage: switch-geoffcloud.sh [--build-only | --stop-ordinary-page-imps | --unattended <revision> <deployed/host commit>]
EOF
  refute_output

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff /dev/null "$tree/calls-masked"
}

@test "it never builds from a branch other than main" {
  setup_test "$tree"
  git -C "$tree/clone" checkout -q -b topic

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
switch from main, not topic
EOF
  refute_output

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff /dev/null "$tree/calls-masked"
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
}

@test "it never builds with uncommitted changes" {
  setup_test "$tree"
  mkdir "$tree/clone/nixos"
  echo committed > "$tree/clone/nixos/marker"
  git -C "$tree/clone" add nixos/marker
  git -C "$tree/clone" commit -qm marker
  git -C "$tree/clone" push -q origin main
  echo edited > "$tree/clone/nixos/marker"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
the checkout has uncommitted changes
EOF
  refute_output

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff /dev/null "$tree/calls-masked"
}

@test "it never builds when git status fails" {
  setup_test "$tree"
  head -c 64 /dev/zero | tr "\0" x > "$tree/clone/.git/index"

  run -128 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
error: bad signature 0x78787878
fatal: index file corrupt
EOF
  refute_output

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff /dev/null "$tree/calls-masked"
}

@test "it never builds when the fetch fails" {
  setup_test "$tree"
  mv "$tree/origin.git" "$tree/origin-gone.git"

  run -128 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
fatal: '$tree/origin.git' does not appear to be a git repository
fatal: Could not read from remote repository.

Please make sure you have the correct access rights
and the repository exists.
EOF
  refute_output

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff /dev/null "$tree/calls-masked"
}

@test "it never builds when origin main has moved on" {
  setup_test "$tree"
  git clone -q "$tree/origin.git" "$tree/other"
  git -C "$tree/other" config maintenance.auto false
  git -C "$tree/other" commit -q --allow-empty -m elsewhere
  git -C "$tree/other" push -q origin main

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
main is not origin/main; pull first
EOF
  refute_output

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff /dev/null "$tree/calls-masked"
}

@test "it never builds when deployed host names a commit that main lacks" {
  local newer
  setup_test "$tree"
  git -C "$tree/clone" commit -q --allow-empty -m newer
  newer="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$newer:refs/tags/deployed/host"
  git -C "$tree/clone" reset -q --hard HEAD~1

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
deployed/host names ${newer:0:7}, which main at $(git -C "$tree/clone" rev-parse --short=7 HEAD) does not hold, so a newer switch may have moved it; pull main and switch again
EOF
  refute_output
  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff /dev/null "$tree/calls-masked"
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$newer"
}

@test "it builds with build only when deployed host names a commit that main lacks" {
  local commit newer
  setup_test "$tree"
  git -C "$tree/clone" commit -q --allow-empty -m newer
  newer="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$newer:refs/tags/deployed/host"
  git -C "$tree/clone" reset -q --hard HEAD~1
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    bash scripts/switch-geoffcloud.sh --build-only

  refute_stderr
  assert_output - << EOF
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
EOF
  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$newer"
}

@test "it never builds when deployed host names a commit the clone has never fetched" {
  local newer
  setup_test "$tree"
  git clone -q "$tree/origin.git" "$tree/other"
  git -C "$tree/other" config maintenance.auto false
  git -C "$tree/other" commit -q --allow-empty -m newer
  newer="$(git -C "$tree/other" rev-parse HEAD)"
  git -C "$tree/other" push -q origin "$newer:refs/tags/deployed/host"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
deployed/host names ${newer:0:7}, which main at $(git -C "$tree/clone" rev-parse --short=7 HEAD) does not hold, so a newer switch may have moved it; pull main and switch again
EOF
  refute_output
  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff /dev/null "$tree/calls-masked"
}

@test "it never builds main with an unpushed commit" {
  setup_test "$tree"
  git -C "$tree/clone" commit -q --allow-empty -m unpushed

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
main is not origin/main; pull first
EOF
  refute_output

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff /dev/null "$tree/calls-masked"
}

@test "it never builds when the commit cannot be archived" {
  local blob
  setup_test "$tree"
  mkdir "$tree/clone/nixos"
  echo committed > "$tree/clone/nixos/marker"
  git -C "$tree/clone" add nixos/marker
  git -C "$tree/clone" commit -qm marker
  git -C "$tree/clone" push -q origin main
  blob="$(git -C "$tree/clone" rev-parse HEAD:nixos/marker)"
  rm -f "$tree/clone/.git/objects/${blob:0:2}/${blob:2}"

  run -255 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
error: invalid object 100644 $blob for 'nixos/marker'
error: cannot read '$blob'
EOF
  refute_output

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff /dev/null "$tree/calls-masked"
}

@test "it leaves no snapshot archive behind when the commit cannot be archived" {
  local blob
  setup_test "$tree"
  mkdir "$tree/clone/nixos"
  echo committed > "$tree/clone/nixos/marker"
  git -C "$tree/clone" add nixos/marker
  git -C "$tree/clone" commit -qm marker
  git -C "$tree/clone" push -q origin main
  blob="$(git -C "$tree/clone" rev-parse HEAD:nixos/marker)"
  rm -f "$tree/clone/.git/objects/${blob:0:2}/${blob:2}"

  run -255 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
error: invalid object 100644 $blob for 'nixos/marker'
error: cannot read '$blob'
EOF
  refute_output

  ls -A "$tree/tmp" > "$tree/tmp-files"
  run -0 diff /dev/null "$tree/tmp-files"
  run -0 diff /dev/null "$tree/calls"
}

@test "it never builds outside a git checkout" {
  setup_test "$tree"
  mkdir "$tree/loose"
  cp "$tree/clone/scripts/switch-geoffcloud.sh" "$tree/clone/scripts/nix-image.sh" "$tree/loose/"

  run -128 --separate-stderr env -C "$tree/loose" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" GIT_CEILING_DIRECTORIES="$tree" \
    bash switch-geoffcloud.sh

  assert_stderr - << EOF
fatal: not a git repository (or any of the parent directories): .git
EOF
  refute_output

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff /dev/null "$tree/calls-masked"
}

@test "it never switches after a failed build" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_ERROR="error: builder for '/nix/store/x.drv' failed with exit code 1" \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
error: builder for '/nix/store/x.drv' failed with exit code 1
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
}

# The real docker CLI, behind the logging stand-in, with no daemon at its socket: docker
# 28.0.4 (CI's ubuntu-24.04 runner image 20261004) and 29.7.2 word that error differently,
# and 28 adds a help line and exits 125, so the case accepts either stderr with its status.
@test "it never switches when docker cannot reach its daemon" {
  local commit
  # under /tmp, not $TMPDIR: the real docker meets a socket in this tree, and a socket path
  # past 107 bytes, the most sun_path holds, makes docker 29.7.2 panic or print another error
  tree="$(mktemp -d -p /tmp)"
  socket_tree="$tree"
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_DOCKER_PASS=1 STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    DOCKER_HOST="unix://$tree/docker.sock" \
    bash scripts/switch-geoffcloud.sh

  assert_output "$(printf '== atc 2.26.2 on the host, 2.27.0 in the gateway\n== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster\n%s\n== build %s' "$kinds_line" "${commit:0:7}")"
  # set -e passes docker's status through: 125 from docker 28.0.4, 1 from docker 29.7.2
  case "$status" in
    125) assert_stderr "$(printf 'docker: Cannot connect to the Docker daemon at unix://%s/docker.sock. Is the docker daemon running?\n\nRun '"'"'docker run --help'"'"' for more information' "$tree")" ;;
    1) assert_stderr "$(printf 'failed to connect to the docker API at unix://%s/docker.sock; check if the path is correct and if the daemon is running: dial unix %s/docker.sock: connect: no such file or directory' "$tree" "$tree")" ;;
    *) fail "exit $status, want 125 (docker 28.0.4) or 1 (docker 29.7.2)" ;;
  esac
  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
}

@test "it never switches when the build prints no system path" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_BUILD_OUT='warning: x' STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
the build printed no system path: warning: x
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
EOF
}

# The copy runs nix inside the pinned Nix image, which no hermetic case can start, so
# the docker stand-in fails it (STUB_COPY_ERROR).
@test "it never activates when the copy fails" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_COPY_ERROR="error: cannot connect to 'root@geoffcloud'" \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
error: cannot connect to 'root@geoffcloud'
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
EOF
}

# The real ssh, behind the logging stand-in, refused by a loopback port where nothing
# listens. The gateway query is the switch's first call to the host, so an unreachable host
# stops the switch before the build.
@test "it warns at each check and fails, rolling nothing back, when the host is unreachable" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc and imp'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/clock:$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_SSH_PASS=1 GEOFFCLOUD_HOST=ssh://root@127.0.0.1:1 \
    bash scripts/switch-geoffcloud.sh

  # ssh ends its own error with a carriage return, which the warnings drop; the checks before the
  # switch fail, so the failed activation rolls nothing back
  assert_stderr "$(printf '%s\n' "warning: ssh: connect to host 127.0.0.1 port 1: Connection refused; switching anyway" "warning: ssh: connect to host 127.0.0.1 port 1: Connection refused; switching anyway" "warning: ssh: connect to host 127.0.0.1 port 1: Connection refused; switching anyway" \
    "warning: ssh: connect to host 127.0.0.1 port 1: Connection refused; switching anyway" "warning: ssh: connect to host 127.0.0.1 port 1: Connection refused; switching anyway")"$'\nnixie is not ready after 30 tries: no report from nixie-0: ssh: connect to host 127.0.0.1 port 1: Connection refused\r\nssh: connect to host 127.0.0.1 port 1: Connection refused\r\nssh: connect to host 127.0.0.1 port 1: Connection refused\r\nssh: connect to host 127.0.0.1 port 1: Connection refused\r\nthe activation of '"${commit:0:7}"' failed with exit 255; no rollback, the checks failed before the switch too'
  assert_output - << EOF
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to ssh://root@127.0.0.1:1
== check ssh://root@127.0.0.1:1 before the switch
== switch ssh://root@127.0.0.1:1
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","ssh://root@127.0.0.1:1","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","ssh://root@127.0.0.1:1","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://ssh://root@127.0.0.1:1","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
["ssh","-o","BatchMode=yes","ssh://root@127.0.0.1:1","NIXOS_INSTALL_BOOTLOADER=0 systemd-run -E LOCALE_ARCHIVE     -E NIXOS_INSTALL_BOOTLOADER -E NIXOS_NO_CHECK --collect --no-ask-password --wait --pipe --quiet     --service-type=exec --unit=switch-geoffcloud-dry-activate '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test/bin/switch-to-configuration'     dry-activate"]
["ssh","-o","BatchMode=yes","ssh://root@127.0.0.1:1","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","ssh://root@127.0.0.1:1","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$(for _ in $(seq 1 30); do printf '%s\n' '["ssh","-o","BatchMode=yes","ssh://root@127.0.0.1:1","k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health"]'; done)
$(check_calls ssh://root@127.0.0.1:1 | tail -n 2)
$(activate_call "$commit" ssh://root@127.0.0.1:1)
EOF
  ls -A "$tree/tmp" > "$tree/tmp-left"
  run -0 diff /dev/null "$tree/tmp-left"
}

@test "it rolls back to the previous system and fails when switch to configuration fails" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_ACTIVATE_FAILED_UNITS=atc-daemon.service \
    STUB_ACTIVATE_STATUS=$'× atc-daemon.service - atc daemon\n     Active: failed (Result: exit-code)' \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
warning: the following units failed: atc-daemon.service
× atc-daemon.service - atc daemon
     Active: failed (Result: exit-code)
== roll back root@geoffcloud from ${commit:0:7}
the activation of ${commit:0:7} failed with exit 4; rolled back to ${earlier:0:7}, which passes the checks
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit" root@geoffcloud "$earlier")
$(rollback_call "$commit")
$(check_calls root@geoffcloud)
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$earlier"
}

@test "it exits 75 with no hint and no rollback while another switch holds the host's lock" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -75 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_ACTIVATE_REFUSED=75 bash scripts/switch-geoffcloud.sh

  assert_stderr 'refused: the host rejected the switch'
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
EOF
  tail -n 4 "$tree/calls" > "$tree/calls-last"
  run -0 diff - "$tree/calls-last" << EOF
$(check_calls root@geoffcloud)
$(activate_call "$commit" root@geoffcloud "$earlier")
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$earlier"
}

@test "it rolls back, and fails naming a rollback that still fails the checks in the step summary" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"
  echo '## switch' > "$tree/summary"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/clock:$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_ACTIVATE_FAILED_UNITS=atc-daemon.service \
    STUB_BROKEN_SYSTEM=/nix/store/pppppppppppppppppppppppppppppppp-nixos-system-geoffcloud-26.05.prev \
    GITHUB_STEP_SUMMARY="$tree/summary" bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
warning: the following units failed: atc-daemon.service
== roll back root@geoffcloud from ${commit:0:7}
nixie is not ready after 30 tries: imp_host: impd refused the client
the activation of ${commit:0:7} failed with exit 4; rolled back to ${earlier:0:7}, which still fails the checks
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
EOF
  run -0 diff - "$tree/summary" << EOF
## switch
the activation of ${commit:0:7} failed with exit 4; rolled back to ${earlier:0:7}, which still fails the checks
EOF
  tail -n 35 "$tree/calls" > "$tree/calls-last"
  run -0 diff - "$tree/calls-last" << EOF
$(check_calls root@geoffcloud | tail -n 1)
$(activate_call "$commit" root@geoffcloud "$earlier")
$(rollback_call "$commit")
$(for _ in $(seq 1 30); do printf '%s\n' "$nixie_ready_call"; done)
$images_call
$pool_call
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$earlier"
}

@test "it fails naming the exit of a rollback whose own activation fails" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_ACTIVATE_FAILED_UNITS=atc-daemon.service STUB_ROLLBACK_FAILED_UNITS=sshd.service \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
warning: the following units failed: atc-daemon.service
== roll back root@geoffcloud from ${commit:0:7}
warning: the following units failed: sshd.service
the activation of ${commit:0:7} failed with exit 4; the rollback to ${earlier:0:7} failed with exit 4
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
EOF
  tail -n 2 "$tree/calls" > "$tree/calls-last"
  run -0 diff - "$tree/calls-last" << EOF
$(activate_call "$commit" root@geoffcloud "$earlier")
$(rollback_call "$commit")
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$earlier"
}

# Only an interception drops an open session at the readlink check, so the ssh stand-in
# does it (STUB_SSH_DROP_AT_READLINK).
@test "it rolls back and fails when the connection drops as it reads the system the host runs after the switch" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_SSH_DROP_AT_READLINK=1 \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
$(printf 'Connection to geoffcloud closed by remote host.\r')
== roll back root@geoffcloud from ${commit:0:7}
the host's running system could not be read after the switch to ${commit:0:7}; rolled back to the previous system, which passes the checks
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
$(rollback_call "$commit")
$(check_calls root@geoffcloud)
EOF
  run -1 git -C "$tree/origin.git" rev-parse -q --verify refs/tags/deployed/host
  refute_output
}

@test "it rolls back to the previous system and fails when the host runs another system after the switch" {
  local commit earlier
  setup_test "$tree"
  earlier="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin "$earlier:refs/tags/deployed/host"
  mkdir -p "$tree/clone/nixos/packages"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -1 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-nixos-system-geoffcloud-old \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
== roll back root@geoffcloud from ${commit:0:7}
the host runs /nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-nixos-system-geoffcloud-old, not the built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test; rolled back to ${earlier:0:7}, which passes the checks
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit" root@geoffcloud "$earlier")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
$(rollback_call "$commit")
$(check_calls root@geoffcloud)
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$earlier"
}

@test "it switches and moves the tag when listing the failed units fails" {
  local commit
  setup_test "$tree"
  mkdir -p "$tree/clone/nixos/packages"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  mkdir -p "$tree/clone/nixos/hosts/geoffcloud"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  git -C "$tree/clone" add nixos/packages/atc.nix nixos/hosts/geoffcloud/configuration.nix
  git -C "$tree/clone" commit -qm 'pin atc'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run -0 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_FAILED_EXIT=1 \
    bash scripts/switch-geoffcloud.sh

  assert_stderr - << EOF
Failed to list units: Connection timed out
EOF
  assert_output - << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== copy to root@geoffcloud
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== check root@geoffcloud before the switch
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== switch root@geoffcloud
== root@geoffcloud runs /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== deployed/host moved to $commit
EOF

  sed -E "s|$tree/tmp/tmp\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
  run -0 diff - "$tree/calls-masked" << EOF
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$kinds_calls
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","$NIX_IMAGE","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]
["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","$tree/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","$NIX_IMAGE","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test"]
$dry_activate_call
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'"]
["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"]
$nixie_lock_call
$(check_calls root@geoffcloud)
$(activate_call "$commit")
["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]
["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]
$(check_calls root@geoffcloud)
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$commit"
}
