#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Hermetic test for switch-geoffcloud.sh --unattended, the switch of the Main workflow's
# switch-host job. Given the revision and the commit that deployed/host held, it builds the
# revision, copies it, and activates it under the host's lock with the held commit as the one the
# host must record, and it never moves the tag. It holds, with exit 3 and "held: <why>" on stderr,
# before it touches the profile, when: the commits since the host's commit move the imp pin; the
# host has no switch alert unit loaded, or no readable credentials file for it; a compatibility check warns or cannot read what it
# compares; the root file system or /boot has too little free space, or /boot is not mounted,
# before the copy; the dry-activate output cannot be read or would stop, restart or reload a unit
# outside the allowlist; the new system differs from the running one in boot, storage or access,
# or the comparison cannot be made; or the host's commit is no ancestor of the revision. A restart
# of the model gateway switches. A host that refuses the activation fails the switch with its
# status. The operator's switch and the checks after the activation are the suite of
# switch-geoffcloud.bats.
# Each case runs the script in its own temporary clone with its own origin, under `env -i`, with the
# docker, ssh and gh stand-ins of switch-geoffcloud.bats, and compares the whole stdout, stderr and
# call log, masking only the snapshot's temporary path.
#
#   bash scripts/run-bats.sh
#   CASE='holds' bash scripts/run-bats.sh   # the cases whose title holds it

# shellcheck disable=SC2030,SC2031 # the cases set their own variables inside run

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
  # the pool query check-hugetlb-pool.sh runs after the image check
  pool_call='["ssh","-o","BatchMode=yes","root@geoffcloud","sysctl -n vm.nr_hugepages; sed -n '"'"'s/^vm\\.nr_hugepages=//p'"'"' /etc/sysctl.d/60-nixos.conf"]'
  # the dry-activate of the built system on root@geoffcloud, which every switch that copies runs
  dry_activate_call='["ssh","-o","BatchMode=yes","root@geoffcloud","NIXOS_INSTALL_BOOTLOADER=0 systemd-run -E LOCALE_ARCHIVE     -E NIXOS_INSTALL_BOOTLOADER -E NIXOS_NO_CHECK --collect --no-ask-password --wait --pipe --quiet     --service-type=exec --unit=switch-geoffcloud-dry-activate '"'"'/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test/bin/switch-to-configuration'"'"'     dry-activate"]'
  tree="$BATS_TEST_TMPDIR"
}

# activate_call <commit> [<host> [<expected commit>]]: the activation call that the ssh stand-in
# logs, for the built system and the host, which is root@geoffcloud by default, with the commit the
# host must record. The script is on stdin, not in the call.
activate_call() {
  local built=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
  jq -cn --arg command "script=\"\$(cat)\"; since=\"\$(date +%s)\"; NIXOS_INSTALL_BOOTLOADER=0 systemd-run -E PATH -E LOCALE_ARCHIVE -E NIXOS_INSTALL_BOOTLOADER -E NIXOS_NO_CHECK --collect --no-ask-password --wait --quiet --service-type=exec --unit=switch-geoffcloud -p OnFailure=switch-geoffcloud-alert.service bash -c \"\$script\" activate-system '$built' '$1' '${3:-}'; status=\$?; journalctl --sync; journalctl -q -o cat --since \"@\$since\" _SYSTEMD_UNIT=switch-geoffcloud.service >&2; exit \"\$status\"" --arg host "${2:-root@geoffcloud}" \
    '["ssh","-o","BatchMode=yes",$host,$command]'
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
  cp "$BATS_TEST_DIRNAME/check-switch-plan.sh" "$BATS_TEST_DIRNAME/compare-system-manifests.sh" \
    "$BATS_TEST_DIRNAME/check-switch-sources.sh" "$tree/clone/scripts/"
  cp "$BATS_TEST_DIRNAME/switch-geoffcloud.sh" "$BATS_TEST_DIRNAME/nix-image.sh" \
    "$BATS_TEST_DIRNAME/check-atc-gateway-skew.sh" "$BATS_TEST_DIRNAME/check-nixie-impd-major.sh" \
    "$BATS_TEST_DIRNAME/check-nixie-ready.sh" "$BATS_TEST_DIRNAME/check-k3s-restart.sh" \
    "$BATS_TEST_DIRNAME/check-atc-secret-kinds.sh" "$BATS_TEST_DIRNAME/check-impd-artifacts.sh" \
    "$BATS_TEST_DIRNAME/check-hugetlb-pool.sh" "$BATS_TEST_DIRNAME/stop-ordinary-page-imps.sh" \
    "$tree/clone/scripts/"
}

# Boot data of an unattended case: commit A holds the files the switch reads, and is the commit that
# deployed/host holds; commit B, the revision, changes a file no check reads. It sets recorded and
# commit, pushes both to origin, and names the calls the stand-ins log.
arrange_revision() {
  define_calls
  mkdir -p "$tree/clone/nixos/packages" "$tree/clone/nixos/hosts/geoffcloud"
  echo '  version = "2.26.2";' > "$tree/clone/nixos/packages/atc.nix"
  echo "$imp_host_pin" > "$tree/clone/nixos/hosts/geoffcloud/configuration.nix"
  echo '    imp.url = "github:zgeoff/impz/091d533e";' > "$tree/clone/nixos/flake.nix"
  echo '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}' > "$tree/clone/nixos/flake.lock"
  git -C "$tree/clone" add -A nixos
  git -C "$tree/clone" commit -qm 'the host runs this'
  recorded="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin main "$recorded:refs/tags/deployed/host"
  echo changed > "$tree/clone/nixos/marker"
  git -C "$tree/clone" add -A nixos
  git -C "$tree/clone" commit -qm 'change the host'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"
}

# write_manifest <file>: a manifest of the host's running system, in the form
# host/read-system-manifest.sh prints, for a case that changes one of its lines
write_manifest() {
  cat > "$1" << 'EOF'
kernel /nix/store/kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk-linux-6.18/bzImage
initrd /nix/store/iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii-initrd/initrd
kernel-params init=/nix/store/system/init console=ttyS0
nr-hugepages none
bootloader /nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-install-systemd-boot.sh
activate 1111111111111111111111111111111111111111111111111111111111111111
file fstab 5555555555555555555555555555555555555555555555555555555555555555
unit sshd.service 2222222222222222222222222222222222222222222222222222222222222222
unit tailscaled.service 3333333333333333333333333333333333333333333333333333333333333333
unit nftables.service 4444444444444444444444444444444444444444444444444444444444444444
EOF
}

# run_unattended [VAR=value…]: the unattended switch of <commit>, with <recorded> as the commit the
# tag held, in the case's clone. The variables after the name reach the stand-ins.
run_unattended() {
  run --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" \
    TMPDIR="$tree/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" \
    STUB_BUILD_SAW="$tree/build-saw" STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:2.27.0 \
    STUB_NIXIE_IMAGES=ghcr.io/zgeoff/nixie:0.31.4 STUB_NIXIE_REPORTS="$nixie_ready" \
    STUB_BUILD_OUT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    STUB_CURRENT=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test \
    "$@" bash scripts/switch-geoffcloud.sh --unattended "${revision:-$commit}" "${held_commit:-$recorded}"
}

# masked_calls: the call log with the snapshot's temporary path masked
masked_calls() {
  sed -E "s|$tree/tmp/tmp\\.[A-Za-z0-9]+|SNAPSHOT|" "$tree/calls" > "$tree/calls-masked"
}

# the calls the stand-ins log, by name: the alert unit's load state, the compatibility checks before
# the build and again before the activation, the build, the closure size and free space queries
# before the copy, the copy, the manifests of the running and the new system, and the activation
define_calls() {
  built=/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test
  # shellcheck disable=SC2016 # $credentials is the remote shell's variable, as the call log records it
  alert_call="$(jq -cn --arg command 'systemctl show -p LoadState --value switch-geoffcloud-alert.service; credentials="$(systemctl cat switch-geoffcloud-alert.service 2> /dev/null | sed -n "s/^ConditionPathExists=//p" | tail -n 1)"; if [ -n "$credentials" ] && [ -f "$credentials" ] && [ -r "$credentials" ]; then echo "readable $credentials"; else echo "unreadable ${credentials:-none}"; fi' \
    '["ssh","-o","BatchMode=yes","root@geoffcloud",$command]')"
  gateway_call='["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n atc get pods -l app=atc-gateway -o '"'"'jsonpath={.items[*].spec.containers[0].image}'"'"'"]'
  nixie_call='["ssh","-o","BatchMode=yes","root@geoffcloud","k3s kubectl -n nixie get pods -l app=nixie -o '"'"'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'"'"'"]'
  build_call='["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","SNAPSHOT:/src:ro","-w","/src","'"$NIX_IMAGE"'","nix","--extra-experimental-features","nix-command flakes","build","--no-link","--print-out-paths","path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel"]'
  closure_call='["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","'"$NIX_IMAGE"'","nix","--extra-experimental-features","nix-command flakes","path-info","-S","'"$built"'"]'
  df_call='["ssh","-o","BatchMode=yes","root@geoffcloud","df -B1 --output=target,avail / /boot"]'
  copy_call='["docker","run","--rm","--network","host","-v","geoffcloud-nix-store:/nix","-v","'"$tree"'/home/.ssh/known_hosts:/root/.ssh/known_hosts:ro","-e","NIX_SSHOPTS=-o BatchMode=yes","'"$NIX_IMAGE"'","nix","--extra-experimental-features","nix-command","copy","--to","ssh://root@geoffcloud","'"$built"'"]'
  running_manifest_call='["ssh","-o","BatchMode=yes","root@geoffcloud","bash -s -- /run/current-system"]'
  new_manifest_call='["ssh","-o","BatchMode=yes","root@geoffcloud","bash -s -- '"'$built'"'"]'
}

# The progress lines an unattended switch prints before its build, and the build's own
build_lines() {
  define_calls
  cat << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
$kinds_line
== build ${commit:0:7}
built $built
EOF
}

# The progress lines of a switch that copied its system to the host
copy_lines() {
  build_lines
  echo '== copy to root@geoffcloud'
}

# The progress lines of a switch that activated its system and passed every check after it
switched_lines() {
  copy_lines
  cat << EOF
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== switch root@geoffcloud
== root@geoffcloud runs $built
== nixie ready: store, imp_host
== impd reports no bad artifact
== root@geoffcloud configures no hugetlb pool
== root@geoffcloud runs ${commit:0:7}
EOF
}

# The calls of a switch before its build: the alert unit, the compatibility checks and the kinds
pre_build_calls() {
  define_calls
  printf '%s\n' "$alert_call" "$gateway_call" "$nixie_call" "$nixie_lock_call" "$kinds_calls"
}

# The calls of a switch up to its dry activate on the host
copied_calls() {
  pre_build_calls
  printf '%s\n' "$build_call" "$closure_call" "$df_call" "$copy_call" "$dry_activate_call"
}

# The calls of a switch up to the comparison of the running and the new manifest
compared_calls() {
  copied_calls
  printf '%s\n' "$running_manifest_call" "$new_manifest_call"
}

# The calls of a switch that activated its system and passed every check after it
switched_calls() {
  compared_calls
  printf '%s\n' "$gateway_call" "$nixie_call" "$nixie_lock_call"
  activate_call "$commit" root@geoffcloud "$recorded"
  printf '%s\n' '["ssh","-o","BatchMode=yes","root@geoffcloud","readlink","/run/current-system"]' \
    '["ssh","-o","BatchMode=yes","root@geoffcloud","systemctl","--failed","--no-legend","--plain"]' \
    "$nixie_ready_call" "$images_call" "$pool_call"
}

# assert_held_without_activation: the switch sent no activation, and the tag stays where it was
assert_held_without_activation() {
  run -1 test -e "$tree/calls.activate"
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$recorded"
}

@test "it activates the revision under the lock with the held commit and leaves the tag to the job" {
  local commit recorded
  setup_test "$tree"
  arrange_revision

  run_unattended

  assert_success
  refute_stderr
  assert_output "$(switched_lines)"
  masked_calls
  run -0 diff - "$tree/calls-masked" <<< "$(switched_calls)"
  run -0 cmp "$BATS_TEST_DIRNAME/host/activate-system.sh" "$tree/calls.activate"
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$recorded"
}

@test "it activates a revision whose plan stops, starts and reloads only the model gateway" {
  local commit recorded
  setup_test "$tree"
  arrange_revision

  run_unattended STUB_DRY_ACTIVATE=$'would stop the following units: model-gateway.service\nwould activate the configuration...\nwould reload the following units: model-gateway.service\nwould start the following units: model-gateway.service'

  assert_success
  refute_stderr
  assert_output "$(switched_lines)"
  masked_calls
  run -0 diff - "$tree/calls-masked" <<< "$(switched_calls)"
  run -0 cmp "$BATS_TEST_DIRNAME/host/activate-system.sh" "$tree/calls.activate"
}

@test "it holds a plan that would restart k3s" {
  local commit recorded
  setup_test "$tree"
  arrange_revision

  run_unattended STUB_DRY_ACTIVATE=$'would stop the following units: k3s.service, model-gateway.service\nwould activate the configuration...'

  assert_failure 3
  assert_output "$(copy_lines)"
  assert_stderr - << 'EOF'
held: the activation would stop, restart or reload a unit outside the allowlist, which can interrupt what the owner must see:
  k3s.service (would stop the following units: k3s.service, model-gateway.service)
EOF
  masked_calls
  run -0 diff - "$tree/calls-masked" <<< "$(copied_calls)"
  assert_held_without_activation
}

@test "it holds a plan that would restart sshd" {
  local commit recorded
  setup_test "$tree"
  arrange_revision

  run_unattended STUB_DRY_ACTIVATE=$'would activate the configuration...\nwould restart the following units: sshd.service'

  assert_failure 3
  assert_output "$(copy_lines)"
  assert_stderr - << 'EOF'
held: the activation would stop, restart or reload a unit outside the allowlist, which can interrupt what the owner must see:
  sshd.service (would restart the following units: sshd.service)
EOF
  masked_calls
  run -0 diff - "$tree/calls-masked" <<< "$(copied_calls)"
  assert_held_without_activation
}

@test "it holds when the dry activate cannot run" {
  local commit recorded
  setup_test "$tree"
  arrange_revision

  run_unattended STUB_DRY_ACTIVATE_LOCKED=1

  assert_failure 3
  assert_output "$(copy_lines)"
  assert_stderr "held: Could not acquire lock"
  masked_calls
  run -0 diff - "$tree/calls-masked" <<< "$(copied_calls)"
  assert_held_without_activation
}

@test "it holds a dry activate that prints no activate line" {
  local commit recorded
  setup_test "$tree"
  arrange_revision

  run_unattended STUB_DRY_ACTIVATE='garbled'

  assert_failure 3
  assert_output "$(copy_lines)"
  assert_stderr 'held: the dry-activate output has no "would activate the configuration..." line, so the plan cannot be read'
  masked_calls
  run -0 diff - "$tree/calls-masked" <<< "$(copied_calls)"
  assert_held_without_activation
}

@test "it holds a new system with another kernel even when no unit restarts" {
  local commit recorded
  setup_test "$tree"
  arrange_revision
  write_manifest "$tree/running-manifest"
  sed 's/6.18/6.19/' "$tree/running-manifest" > "$tree/new-manifest"

  run_unattended STUB_MANIFEST_RUNNING="$tree/running-manifest" STUB_MANIFEST_NEW="$tree/new-manifest"

  assert_failure 3
  assert_output "$(copy_lines)"
  assert_stderr - << 'EOF'
held: the new system changes boot, storage or access on the host (< running, > new):
  < kernel /nix/store/kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk-linux-6.18/bzImage
  > kernel /nix/store/kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk-linux-6.19/bzImage
EOF
  masked_calls
  run -0 diff - "$tree/calls-masked" <<< "$(compared_calls)"
  assert_held_without_activation
}

@test "it holds a new system whose nftables rules change in place" {
  local commit recorded
  setup_test "$tree"
  arrange_revision
  write_manifest "$tree/running-manifest"
  sed 's/nftables.service 4444/nftables.service 5555/' "$tree/running-manifest" > "$tree/new-manifest"

  run_unattended STUB_MANIFEST_RUNNING="$tree/running-manifest" STUB_MANIFEST_NEW="$tree/new-manifest"

  assert_failure 3
  assert_output "$(copy_lines)"
  assert_stderr - << 'EOF'
held: the new system changes boot, storage or access on the host (< running, > new):
  < unit nftables.service 4444444444444444444444444444444444444444444444444444444444444444
  > unit nftables.service 5555444444444444444444444444444444444444444444444444444444444444
EOF
  masked_calls
  run -0 diff - "$tree/calls-masked" <<< "$(compared_calls)"
  assert_held_without_activation
}

@test "it holds when the system's manifest cannot be read" {
  local commit recorded
  setup_test "$tree"
  arrange_revision

  run_unattended STUB_MANIFEST_FAILED=1

  assert_failure 3
  assert_output "$(copy_lines)"
  assert_stderr "held: read-system-manifest: no NixOS system at '/run/current-system'"
  masked_calls
  run -0 diff - "$tree/calls-masked" << EOF
$(copied_calls)
$running_manifest_call
EOF
  assert_held_without_activation
}

@test "it holds before the copy when the root file system has too little free space" {
  local commit recorded
  setup_test "$tree"
  arrange_revision

  run_unattended STUB_ROOT_FREE=3000000000

  assert_failure 3
  assert_output "$(build_lines)"
  assert_stderr "held: the host's root file system has 3000000000 bytes free, less than the closure's 2000000000 bytes and 2 GiB of headroom"
  masked_calls
  run -0 diff - "$tree/calls-masked" << EOF
$(pre_build_calls)
$build_call
$closure_call
$df_call
EOF
  assert_held_without_activation
}

@test "it holds before the copy when boot has less free space than its floor" {
  local commit recorded
  setup_test "$tree"
  arrange_revision

  run_unattended STUB_BOOT_FREE=134217727

  assert_failure 3
  assert_output "$(build_lines)"
  assert_stderr "held: the host's /boot has 134217727 bytes free, less than its floor of 134217728 bytes; keep the last two generations with nix-env -p /nix/var/nix/profiles/system --delete-generations +2, so a rollback stays possible, then switch by hand, whose boot loader install removes the old entries"
  masked_calls
  run -0 diff - "$tree/calls-masked" << EOF
$(pre_build_calls)
$build_call
$closure_call
$df_call
EOF
  assert_held_without_activation
}

@test "it holds before the copy when boot is not mounted" {
  local commit recorded
  setup_test "$tree"
  arrange_revision

  run_unattended STUB_BOOT_TARGET=/

  assert_failure 3
  assert_output "$(build_lines)"
  assert_stderr "held: the host has no /boot file system mounted (df reads /boot as /)"
  masked_calls
  run -0 diff - "$tree/calls-masked" << EOF
$(pre_build_calls)
$build_call
$closure_call
$df_call
EOF
  assert_held_without_activation
}

@test "it holds before the build when the host has no switch alert unit" {
  local commit recorded
  setup_test "$tree"
  arrange_revision
  define_calls

  run_unattended STUB_ALERT_LOAD_STATE=not-found

  assert_failure 3
  refute_output
  assert_stderr "held: the host has no switch-geoffcloud-alert unit loaded (LoadState not-found), so a failed activation would not alert; switch by hand once to install it (docs/runbooks/prod-apply.md#set-up-the-host-switch-identity)"
  run -0 diff - "$tree/calls" <<< "$alert_call"
  assert_held_without_activation
}

@test "it holds before the build when the switch alert unit's credentials file is missing" {
  local commit recorded
  setup_test "$tree"
  arrange_revision
  define_calls

  run_unattended STUB_ALERT_CREDENTIALS_MISSING=1

  assert_failure 3
  refute_output
  assert_stderr "held: the host's switch-geoffcloud-alert unit has no readable credentials file at /var/lib/tank-cloud/host-secrets/drift-check/credentials, so systemd would skip the alert of a failed activation; install the drift check's credentials with scripts/install-drift-check-credentials.sh (docs/runbooks/prod-apply.md#set-up-the-host-switch-identity)"
  run -0 diff - "$tree/calls" <<< "$alert_call"
  assert_held_without_activation
}

@test "it holds a revision that moves the imp pin and builds nothing" {
  local commit recorded
  setup_test "$tree"
  arrange_revision
  sed -i 's/091d533e/1234abcd/' "$tree/clone/nixos/flake.nix"
  git -C "$tree/clone" commit -qam 'move imp'
  git -C "$tree/clone" push -q origin main
  commit="$(git -C "$tree/clone" rev-parse HEAD)"

  run_unattended

  assert_failure 3
  refute_output
  assert_stderr "held: the change moves the imp pin; copy impd's database first with scripts/copy-impd-db.sh, then switch by hand"
  run -0 diff /dev/null "$tree/calls"
  assert_held_without_activation
}

@test "it holds a daemon pin a major release behind the running gateway before the build" {
  local commit recorded
  setup_test "$tree"
  arrange_revision
  define_calls

  run_unattended STUB_GATEWAY_IMAGES=ghcr.io/zgeoff/atc-gateway:3.0.0

  assert_failure 3
  refute_output
  assert_stderr "held: the switch would run atc 2.26.2 on the host, but an atc gateway pod runs atc 3.0.0, and atc changes its daemon protocol in a major release; deploy an atc-gateway 2.x image first (docs/runbooks/host-switches.md, Prepare and switch)"
  run -0 diff - "$tree/calls" << EOF
$alert_call
$gateway_call
EOF
  assert_held_without_activation
}

@test "it holds when no nixie pod runs, so the impd major cannot be compared" {
  local commit recorded
  setup_test "$tree"
  arrange_revision
  define_calls

  run_unattended STUB_NIXIE_IMAGES=

  assert_failure 3
  assert_output "== atc 2.26.2 on the host, 2.27.0 in the gateway"
  assert_stderr "held: no nixie pod runs, so the switch cannot tell which impd it speaks; wait for its rollout (kubectl -n nixie rollout status statefulset nixie)"
  run -0 diff - "$tree/calls" << EOF
$alert_call
$gateway_call
$nixie_call
EOF
  assert_held_without_activation
}

@test "it holds when the gateway moves to another major during the build" {
  local commit recorded
  setup_test "$tree"
  arrange_revision

  run_unattended STUB_GATEWAY_LATER_IMAGES=ghcr.io/zgeoff/atc-gateway:3.0.0

  assert_failure 3
  assert_output "$(copy_lines)"
  assert_stderr "held: the switch would run atc 2.26.2 on the host, but an atc gateway pod runs atc 3.0.0, and atc changes its daemon protocol in a major release; deploy an atc-gateway 2.x image first (docs/runbooks/host-switches.md, Prepare and switch)"
  masked_calls
  run -0 diff - "$tree/calls-masked" << EOF
$(compared_calls)
$gateway_call
EOF
  assert_held_without_activation
}

@test "it fails with the host's status when the host refuses the activation" {
  local commit recorded
  setup_test "$tree"
  arrange_revision

  run_unattended STUB_ACTIVATE_REFUSED=70

  assert_failure 70
  assert_output - << EOF
$(copy_lines)
== atc 2.26.2 on the host, 2.27.0 in the gateway
== impd 3.4.0 on the host, nixie 0.31.4 (imp-client 3.2.1) in the cluster
== switch root@geoffcloud
EOF
  assert_stderr 'refused: the host rejected the switch'
  masked_calls
  run -0 diff - "$tree/calls-masked" << EOF
$(compared_calls)
$gateway_call
$nixie_call
$nixie_lock_call
$(activate_call "$commit" root@geoffcloud "$recorded")
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/deployed-host"
  run -0 diff - "$tree/deployed-host" <<< "$recorded"
}

@test "it holds when the host's commit is no ancestor of the revision" {
  local commit recorded
  setup_test "$tree"
  arrange_revision
  git -C "$tree/clone" checkout -q -b elsewhere "$recorded"
  git -C "$tree/clone" commit -q --allow-empty -m 'a commit off the revision'
  held_commit="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" checkout -q main

  run_unattended

  assert_failure 3
  refute_output
  assert_stderr "held: deployed/host at $held_commit is not an ancestor of $commit, so the switch cannot say what the host runs"
  run -0 diff /dev/null "$tree/calls"
  assert_held_without_activation
}

@test "it fails when the revision is not on origin main" {
  local commit recorded
  setup_test "$tree"
  arrange_revision
  git -C "$tree/clone" commit -q --allow-empty -m 'unpushed'
  revision="$(git -C "$tree/clone" rev-parse HEAD)"

  run_unattended

  assert_failure 1
  refute_output
  assert_stderr "$revision is not on main"
  run -0 diff /dev/null "$tree/calls"
  assert_held_without_activation
}

@test "it builds the revision it is given while the checkout stays on another branch with edits" {
  local commit recorded
  setup_test "$tree"
  arrange_revision
  git -C "$tree/clone" checkout -q -b topic "$recorded"
  echo edited > "$tree/clone/nixos/marker"

  run_unattended

  assert_success
  refute_stderr
  assert_output "$(switched_lines)"
  masked_calls
  run -0 diff - "$tree/calls-masked" <<< "$(switched_calls)"
  run -0 diff - "$tree/build-saw/nixos/marker" <<< changed
}

@test "it fails with a usage error when it gets no revision or no held commit" {
  setup_test "$tree"

  run -2 --separate-stderr env -C "$tree/clone" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 STUB_LOG="$tree/calls" bash scripts/switch-geoffcloud.sh --unattended abc

  refute_output
  assert_stderr 'usage: switch-geoffcloud.sh [--build-only | --stop-ordinary-page-imps | --unattended <revision> <deployed/host commit>]'
  run -0 diff /dev/null "$tree/calls"
}
