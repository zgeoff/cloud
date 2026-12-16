#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for check-switch-sources.sh: against a real git repository in the case tree, it passes a
# change that leaves the imp pin and the disk layout alone, and holds with exit 3 a change that
# moves the imp input, its lock entry, the imp-host or imp-base image pin, or that touches the disk
# layout or the ZFS datasets, naming each reason. A commit git cannot read holds too. Each case runs
# the script under `env -i` with git's global and system config off.
#
#   bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/check-switch-sources.sh"
  # The suite's own git calls (the arrange steps, outside `env -i`) read no repository, user or
  # system setting from the caller's environment, and commit as a fixed identity.
  while read -r name; do unset "$name"; done < <(compgen -e GIT_)
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME=test GIT_COMMITTER_NAME=test \
    GIT_AUTHOR_EMAIL=test@example.invalid GIT_COMMITTER_EMAIL=test@example.invalid
  tree="$BATS_TEST_TMPDIR"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: a repository whose first commit holds the files the script reads, which sets
# running to that commit
setup_test() {
  local tree="$1"
  mkdir -p "$tree/bin" "$tree/home" "$tree/tmp" "$tree/repo/nixos/hosts/geoffcloud" "$tree/repo/nixos/modules"
  git -C "$tree/repo" init -q -b main
  # no auto maintenance: a commit's detached repack could still write into the repository while
  # bats removes the case tree
  git -C "$tree/repo" config maintenance.auto false
  echo '    imp.url = "github:zgeoff/impz/091d533e";' > "$tree/repo/nixos/flake.nix"
  echo '{"nodes":{"imp":{"locked":{"rev":"091d533e"}},"nixpkgs":{"locked":{"rev":"abc"}}}}' > "$tree/repo/nixos/flake.lock"
  cat > "$tree/repo/nixos/hosts/geoffcloud/configuration.nix" << 'EOF'
    image = "ghcr.io/zgeoff/imp-host:9.0.0@sha256:aaaa";
    impRegistryImage = "ghcr.io/zgeoff/imp-base:9.0.0@sha256:bbbb";
    services.model-gateway.enable = true;
EOF
  echo 'disk = 1;' > "$tree/repo/nixos/hosts/geoffcloud/disko.nix"
  echo 'tank = 1;' > "$tree/repo/nixos/modules/tank-cloud.nix"
  echo 'key = 1;' > "$tree/repo/nixos/modules/imp-dataset-key.nix"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'start the history'
  running="$(git -C "$tree/repo" rev-parse HEAD)"
}

# commit_edit <file> <sed expression>: edits the file and commits it, and sets head
commit_edit() {
  sed -i -e "$2" "$tree/repo/$1"
  git -C "$tree/repo" commit -qam "edit $1"
  head="$(git -C "$tree/repo" rev-parse HEAD)"
}

# run_script <running> <revision>
run_script() {
  run --separate-stderr env -C "$tree/repo" -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 bash "$script" "$1" "$2"
}

@test "it passes with no output a change to the gateway's route" {
  local head running
  setup_test "$tree"
  commit_edit nixos/hosts/geoffcloud/configuration.nix 's/enable = true/enable = false/'

  run_script "$running" "$head"

  assert_success
  refute_output
  refute_stderr
}

@test "it holds a change to the imp input in the flake" {
  local head running
  setup_test "$tree"
  commit_edit nixos/flake.nix 's/091d533e/1234abcd/'

  run_script "$running" "$head"

  assert_failure 3
  refute_output
  assert_stderr "held: the change moves the imp pin; copy impd's database first with scripts/copy-impd-db.sh, then switch by hand"
}

@test "it holds a change to the imp entry of the lock" {
  local head running
  setup_test "$tree"
  commit_edit nixos/flake.lock 's/"rev":"091d533e"/"rev":"1234abcd"/'

  run_script "$running" "$head"

  assert_failure 3
  assert_stderr "held: the change moves the imp pin; copy impd's database first with scripts/copy-impd-db.sh, then switch by hand"
}

@test "it passes a change to another entry of the lock" {
  local head running
  setup_test "$tree"
  commit_edit nixos/flake.lock 's/"rev":"abc"/"rev":"def"/'

  run_script "$running" "$head"

  assert_success
  refute_output
  refute_stderr
}

@test "it holds a change to the imp-host image pin" {
  local head running
  setup_test "$tree"
  commit_edit nixos/hosts/geoffcloud/configuration.nix 's/imp-host:9.0.0/imp-host:9.1.0/'

  run_script "$running" "$head"

  assert_failure 3
  assert_stderr "held: the change moves the imp pin; copy impd's database first with scripts/copy-impd-db.sh, then switch by hand"
}

@test "it holds a change to the imp-base image pin" {
  local head running
  setup_test "$tree"
  commit_edit nixos/hosts/geoffcloud/configuration.nix 's/imp-base:9.0.0/imp-base:9.1.0/'

  run_script "$running" "$head"

  assert_failure 3
  assert_stderr "held: the change moves the imp pin; copy impd's database first with scripts/copy-impd-db.sh, then switch by hand"
}

@test "it holds a change to the disk layout and the datasets, naming both files" {
  local head running
  setup_test "$tree"
  sed -i 's/disk = 1/disk = 2/' "$tree/repo/nixos/hosts/geoffcloud/disko.nix"
  commit_edit nixos/modules/tank-cloud.nix 's/tank = 1/tank = 2/'

  run_script "$running" "$head"

  assert_failure 3
  assert_stderr "held: the change touches the disk layout or the ZFS datasets (nixos/hosts/geoffcloud/disko.nix nixos/modules/tank-cloud.nix); get the owner's approval for a disk snapshot first, then switch by hand"
}

@test "it holds a change that moves imp and the disk layout with both reasons" {
  local head running
  setup_test "$tree"
  sed -i 's/091d533e/1234abcd/' "$tree/repo/nixos/flake.nix"
  commit_edit nixos/modules/imp-dataset-key.nix 's/key = 1/key = 2/'

  run_script "$running" "$head"

  assert_failure 3
  assert_stderr - << 'EOF'
held: the change moves the imp pin; copy impd's database first with scripts/copy-impd-db.sh, then switch by hand
held: the change touches the disk layout or the ZFS datasets (nixos/modules/imp-dataset-key.nix); get the owner's approval for a disk snapshot first, then switch by hand
EOF
}

@test "it holds when git cannot read a commit it compares" {
  local running
  setup_test "$tree"

  run_script "$running" 0000000000000000000000000000000000000000

  assert_failure 3
  refute_output
  assert_stderr - << EOF
fatal: path 'nixos/flake.nix' exists on disk, but not in '0000000000000000000000000000000000000000'
held: git could not read the imp pins at $running and 0000000000000000000000000000000000000000, so the switch cannot tell whether imp moves
EOF
}

@test "it fails with a usage error when it gets one argument" {
  setup_test "$tree"

  run -2 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" abc

  assert_stderr 'usage: check-switch-sources.sh <running commit> <revision>'
}
