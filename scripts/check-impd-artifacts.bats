#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for check-impd-artifacts.sh: it passes when impd's info report lists no bad artifact, and
# fails when the report has no artifacts field (an impd older than 8.21.0), naming each listed bad
# artifact with its part and problem, and how many more the report counts beyond its 50 listed. It
# stops with podman's exit code when imp-host is gone, quotes a name that holds a newline, and
# prints its usage without a host or with an empty one. ssh is
# the NixOS host stand-in from scripts/src/test-utils/shell, which answers the info report from the
# case's STUB_IMPD_INFO. Each case runs the script under `env -i` and compares its stdout, stderr
# and ssh call log.
#
#   bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  load 'src/test-utils/shell/create-stub-nixos-ssh.sh'
  load 'src/test-utils/shell/create-stub-remote-tools.sh'
  load 'src/test-utils/shell/require-remote-tool-stubs.sh'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/check-impd-artifacts.sh"
  # the one remote command the check runs, as the call log records it
  info_call='["ssh","-o","BatchMode=yes","root@geoffcloud","podman exec imp-host impz info --json"]'
  tree="$BATS_TEST_TMPDIR"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: the home and temp folders the cases run with, the ssh stand-in, fail-closed
# stand-ins for the other remote tools, and a guard that ends the case unless each resolves to a
# stand-in
setup_test() {
  local tree="$1"
  mkdir -p "$tree/bin" "$tree/home" "$tree/tmp"
  : > "$tree/calls"
  create_stub_nixos_ssh "$tree/bin"
  create_stub_remote_tools "$tree/bin" "$tree/calls" scp sftp rsync tailscale
  require_remote_tool_stubs "$tree/bin"
}

@test "it passes when impd reports no bad artifact" {
  setup_test "$tree"

  run -0 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" \
    STUB_IMPD_INFO='{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}' \
    bash "$script" root@geoffcloud

  assert_output '== impd reports no bad artifact'
  refute_stderr

  run -0 diff - "$tree/calls" <<< "$info_call"
}

@test "it fails when impd predates the artifact check" {
  setup_test "$tree"

  run -1 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" \
    STUB_IMPD_INFO='{"version":"8.20.0"}' \
    bash "$script" root@geoffcloud

  refute_output
  assert_stderr - << 'EOF'
impd 8.20.0 predates the artifact check, which impd 8.21.0 added
EOF

  run -0 diff - "$tree/calls" <<< "$info_call"
}

@test "it fails naming the one bad artifact" {
  setup_test "$tree"

  run -1 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" \
    STUB_IMPD_INFO='{"version":"8.21.0","artifacts":{"bad":[{"id":"img-01a2","kind":"image","name":"pv-base","parts":[{"part":"disk","problem":"missing"}]}],"badCount":1}}' \
    bash "$script" root@geoffcloud

  refute_output
  assert_stderr - << 'EOF'
impd's image pv-base has its disk missing
re-add each image from its reference with `impz image add <ref> --name <name>` (docs/runbooks/restore-geoff-cloud.md, Roll impd's database back)
EOF

  run -0 diff - "$tree/calls" <<< "$info_call"
}

@test "it names each artifact without a name by its id and gives the checkpoint hint" {
  setup_test "$tree"

  run -1 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" \
    STUB_IMPD_INFO='{"version":"8.21.0","artifacts":{"bad":[{"id":"ckp-07f3","kind":"checkpoint","name":null,"parts":[{"part":"disk","problem":"unreadable"}]},{"id":"slp-0a1b","kind":"sleep","name":null,"parts":[{"part":"disk","problem":"missing"}]}],"badCount":2}}' \
    bash "$script" root@geoffcloud

  refute_output
  assert_stderr - << 'EOF'
impd's checkpoint ckp-07f3 has its disk unreadable
impd's sleep slp-0a1b has its disk missing
delete each checkpoint whose disk is gone with `impz checkpoint rm <imp> <checkpoint>`, after `impz checkpoint unpin <imp> <checkpoint>` when it is pinned
EOF

  run -0 diff - "$tree/calls" <<< "$info_call"
}

@test "it says how many more bad artifacts impd counts than it lists" {
  setup_test "$tree"

  run -1 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" \
    STUB_IMPD_INFO='{"version":"8.21.0","artifacts":{"bad":[{"id":"img-00","kind":"image","name":"img00","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-01","kind":"image","name":"img01","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-02","kind":"image","name":"img02","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-03","kind":"image","name":"img03","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-04","kind":"image","name":"img04","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-05","kind":"image","name":"img05","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-06","kind":"image","name":"img06","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-07","kind":"image","name":"img07","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-08","kind":"image","name":"img08","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-09","kind":"image","name":"img09","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-10","kind":"image","name":"img10","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-11","kind":"image","name":"img11","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-12","kind":"image","name":"img12","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-13","kind":"image","name":"img13","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-14","kind":"image","name":"img14","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-15","kind":"image","name":"img15","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-16","kind":"image","name":"img16","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-17","kind":"image","name":"img17","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-18","kind":"image","name":"img18","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-19","kind":"image","name":"img19","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-20","kind":"image","name":"img20","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-21","kind":"image","name":"img21","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-22","kind":"image","name":"img22","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-23","kind":"image","name":"img23","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-24","kind":"image","name":"img24","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-25","kind":"image","name":"img25","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-26","kind":"image","name":"img26","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-27","kind":"image","name":"img27","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-28","kind":"image","name":"img28","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-29","kind":"image","name":"img29","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-30","kind":"image","name":"img30","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-31","kind":"image","name":"img31","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-32","kind":"image","name":"img32","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-33","kind":"image","name":"img33","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-34","kind":"image","name":"img34","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-35","kind":"image","name":"img35","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-36","kind":"image","name":"img36","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-37","kind":"image","name":"img37","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-38","kind":"image","name":"img38","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-39","kind":"image","name":"img39","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-40","kind":"image","name":"img40","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-41","kind":"image","name":"img41","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-42","kind":"image","name":"img42","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-43","kind":"image","name":"img43","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-44","kind":"image","name":"img44","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-45","kind":"image","name":"img45","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-46","kind":"image","name":"img46","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-47","kind":"image","name":"img47","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-48","kind":"image","name":"img48","parts":[{"part":"disk","problem":"missing"}]},{"id":"img-49","kind":"image","name":"img49","parts":[{"part":"disk","problem":"missing"}]}],"badCount":53}}' \
    bash "$script" root@geoffcloud

  refute_output
  assert_stderr - << 'EOF'
impd's image img00 has its disk missing
impd's image img01 has its disk missing
impd's image img02 has its disk missing
impd's image img03 has its disk missing
impd's image img04 has its disk missing
impd's image img05 has its disk missing
impd's image img06 has its disk missing
impd's image img07 has its disk missing
impd's image img08 has its disk missing
impd's image img09 has its disk missing
impd's image img10 has its disk missing
impd's image img11 has its disk missing
impd's image img12 has its disk missing
impd's image img13 has its disk missing
impd's image img14 has its disk missing
impd's image img15 has its disk missing
impd's image img16 has its disk missing
impd's image img17 has its disk missing
impd's image img18 has its disk missing
impd's image img19 has its disk missing
impd's image img20 has its disk missing
impd's image img21 has its disk missing
impd's image img22 has its disk missing
impd's image img23 has its disk missing
impd's image img24 has its disk missing
impd's image img25 has its disk missing
impd's image img26 has its disk missing
impd's image img27 has its disk missing
impd's image img28 has its disk missing
impd's image img29 has its disk missing
impd's image img30 has its disk missing
impd's image img31 has its disk missing
impd's image img32 has its disk missing
impd's image img33 has its disk missing
impd's image img34 has its disk missing
impd's image img35 has its disk missing
impd's image img36 has its disk missing
impd's image img37 has its disk missing
impd's image img38 has its disk missing
impd's image img39 has its disk missing
impd's image img40 has its disk missing
impd's image img41 has its disk missing
impd's image img42 has its disk missing
impd's image img43 has its disk missing
impd's image img44 has its disk missing
impd's image img45 has its disk missing
impd's image img46 has its disk missing
impd's image img47 has its disk missing
impd's image img48 has its disk missing
impd's image img49 has its disk missing
and 3 more bad artifacts that impd does not list
re-add each image from its reference with `impz image add <ref> --name <name>` (docs/runbooks/restore-geoff-cloud.md, Roll impd's database back)
EOF

  run -0 diff - "$tree/calls" <<< "$info_call"
}

@test "it stops with podman exit code when imp host is gone" {
  setup_test "$tree"

  run -125 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" \
    STUB_IMP_HOST_GONE=1 bash "$script" root@geoffcloud

  refute_output
  assert_stderr 'Error: no container with name or ID "imp-host" found: no such container'

  run -0 diff - "$tree/calls" <<< "$info_call"
}

@test "it prints its usage without a host" {
  setup_test "$tree"

  run -2 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" \
    bash "$script"

  refute_output
  assert_stderr 'usage: check-impd-artifacts.sh <host>'

  run -0 diff /dev/null "$tree/calls"
}

@test "it prints its usage for an empty host and never calls ssh" {
  setup_test "$tree"

  run -2 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" \
    bash "$script" ""

  refute_output
  assert_stderr 'usage: check-impd-artifacts.sh <host>'

  run -0 diff /dev/null "$tree/calls"
}

@test "it quotes a checkpoint name that holds a newline so its part stays on one line" {
  setup_test "$tree"

  run -1 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" \
    STUB_IMPD_INFO='{"version":"8.21.0","artifacts":{"bad":[{"id":"ckp-0c2d","kind":"checkpoint","name":"before\nafter","parts":[{"part":"disk","problem":"missing"}]}],"badCount":1}}' \
    bash "$script" root@geoffcloud

  refute_output
  assert_stderr - << 'EOF2'
impd's checkpoint "before\nafter" has its disk missing
delete each checkpoint whose disk is gone with `impz checkpoint rm <imp> <checkpoint>`, after `impz checkpoint unpin <imp> <checkpoint>` when it is pinned
EOF2

  run -0 diff - "$tree/calls" <<< "$info_call"
}

@test "it tells the operator to make a bad template again from an imp" {
  setup_test "$tree"

  run -1 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" \
    STUB_IMPD_INFO='{"version":"8.21.0","artifacts":{"bad":[{"id":"tpl-5e6f","kind":"template","name":"node-base","parts":[{"part":"disk","problem":"missing"}]}],"badCount":1}}' \
    bash "$script" root@geoffcloud

  refute_output
  assert_stderr - << 'EOF'
impd's template node-base has its disk missing
remove each template with `impz image rm <name>` and make it again with `impz template create <imp> <name>`
EOF

  run -0 diff - "$tree/calls" <<< "$info_call"
}
