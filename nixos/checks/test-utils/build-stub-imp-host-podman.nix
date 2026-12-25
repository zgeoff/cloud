# A stand-in podman for the host build lag check (nixos/modules/host-build-lag.sh) and the agent
# image build (nixos/modules/agent-image-build.sh): it answers their impd calls through
# `podman exec imp-host impz` and the reads of the container's files that the agent image build
# makes, from a state directory, $IMPD_STATE, and records each call's argv as one JSON line in
# $IMPD_STATE/calls.
#
#   PODMAN=<this> IMPD_STATE=/tmp/impd agent-image-build
#
# The state directory holds:
#   - images.json, impd's images as `impz images list` prints them: an array of objects;
#   - unreachable, optional: a count of `exec imp-host` calls still to fail, each as podman fails
#     an exec while the imp-host container does not exist, which the stand-in counts down;
#   - unauthorized, optional: a count of calls still to fail once unreachable has none left, each
#     as impz fails a call that impd refuses with 401, which the stand-in counts down;
#   - version, optional: the imp version that `impz info` and `impz info --json` print;
#   - json-only, optional: when it exists, impz answers as from its new command layout on:
#     `impz info` prints JSON, and --json is an unknown flag, which exits 2 with its error as JSON;
#   - stale-view, optional: when it exists, every `exec imp-host impz` call that passes no
#     `-e HOME=<home>` fails as impz fails a call that impd refuses with 401, as real Podman's exec
#     does from a mount namespace made before the container started;
#   - container, optional: a directory that stands for the imp-host container's filesystem, which
#     `exec imp-host cat` and `exec imp-host stat` read;
#   - container-ids, optional: the imp-host container's ID at each inspect, one per line, which
#     stands for a container that a later inspect finds recreated; an empty line stands for no
#     container.
#
# `exec imp-host impz images list` prints images.json on one line. Each failure of impz is one line
# of JSON on stderr. `exec imp-host impz info`, with a version file, prints the first line of the old
# `impz info`, the version, its label padded to 12 characters, and no other line, and
# `exec imp-host impz info --json` prints a JSON object that holds only the version. An exec whose
# first options are `-e HOME=<home>` is answered as the same exec without them.
# `exec imp-host cat <path>` prints container/<path>, or fails with "cat: <path>: No such file or
# directory" and status 1 when it is not a file, and `exec imp-host stat -c %a <path>` prints its
# mode, or fails with "stat: cannot statx '<path>': No such file or directory" and status 1 when it
# is missing. `container inspect --format {{.Id}} imp-host` prints the first line of container-ids,
# and removes it while another line follows, or fails with 'Error: no such container "imp-host"' and
# status 125 without the file or for an empty line. Any other call fails with "unexpected: <argv>"
# and status 97. Without $IMPD_STATE it exits 2.
#
# What it assumes of impz 9, from zgeoff/impz (apps/cli/src/commands/images-command.ts,
# apps/cli/src/cli/build-failure.ts, apps/cli/src/cli/print-failure.ts,
# apps/cli/src/cli/run-action.ts and apps/cli/src/output/format-json.ts): `impz images list` prints
# an image list as JSON on one line, with the fields id, name, ref, digest, source, createdAt,
# sizeBytes and pinned; impz prints a refused call as the line
# {"error":{"kind":"refused","code":<code>,"message":<message>}} on stderr and exits 1, with the code
# UNAUTHORIZED and the message 'unauthorized: set IMP_TOKEN to the token from <IMP_DATA_DIR>/token,
# or run impz login <url>' for a 401 from impd. podman prints 'Error: no container with name or ID
# "<name>" found: no such container' and exits 125 for an exec in a container that does not exist,
# and 'Error: no such container "<name>"' and exits 125 for an inspect of a container that does not
# exist (checked against podman 5); an exec exits with the status of the command it runs, whose
# messages here are GNU coreutils'. nixos/checks/test-utils-check.nix tests it.
{ pkgs }:
pkgs.lib.getExe (
  pkgs.writeShellApplication {
    name = "podman-answering-impz";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.jq
    ];
    text = ''
      if [ -z "''${IMPD_STATE:-}" ]; then
        echo "podman-answering-impz: set IMPD_STATE to the directory that holds impd's images" >&2
        exit 2
      fi
      jq -cn '$ARGS.positional' --args -- "$@" >> "$IMPD_STATE/calls"
      home_given=
      if [ "$#" -ge 3 ] && [ "$1 $2" = "exec -e" ] && [ "''${3#HOME=}" != "$3" ]; then
        home_given=1
        shift 3
        set -- exec "$@"
      fi
      if [ "$#" -ge 3 ] && [ "$1 $2" = "exec imp-host" ] && [ -s "$IMPD_STATE/unreachable" ]; then
        left=$(cat "$IMPD_STATE/unreachable")
        if [ "$left" -gt 0 ]; then
          echo $((left - 1)) > "$IMPD_STATE/unreachable"
          echo 'Error: no container with name or ID "imp-host" found: no such container' >&2
          exit 125
        fi
      fi
      if [ "$#" -ge 3 ] && [ "$1 $2 $3" = "exec imp-host impz" ] && [ -e "$IMPD_STATE/stale-view" ] && [ -z "$home_given" ]; then
        echo '{"error":{"kind":"refused","code":"UNAUTHORIZED","message":"unauthorized: set IMP_TOKEN to the token from <IMP_DATA_DIR>/token, or run impz login <url>"}}' >&2
        exit 1
      fi
      if [ "$#" -eq 4 ] && [ "$1 $2 $3" = "exec imp-host cat" ]; then
        if [ ! -f "$IMPD_STATE/container$4" ]; then
          echo "cat: $4: No such file or directory" >&2
          exit 1
        fi
        cat "$IMPD_STATE/container$4"
        exit 0
      fi
      if [ "$#" -eq 6 ] && [ "$1 $2 $3 $4 $5" = "exec imp-host stat -c %a" ]; then
        if [ ! -e "$IMPD_STATE/container$6" ]; then
          echo "stat: cannot statx '$6': No such file or directory" >&2
          exit 1
        fi
        stat -c %a "$IMPD_STATE/container$6"
        exit 0
      fi
      if [ "$#" -ge 3 ] && [ "$1 $2 $3" = "exec imp-host impz" ] && [ -s "$IMPD_STATE/unauthorized" ]; then
        left=$(cat "$IMPD_STATE/unauthorized")
        if [ "$left" -gt 0 ]; then
          echo $((left - 1)) > "$IMPD_STATE/unauthorized"
          echo '{"error":{"kind":"refused","code":"UNAUTHORIZED","message":"unauthorized: set IMP_TOKEN to the token from <IMP_DATA_DIR>/token, or run impz login <url>"}}' >&2
          exit 1
        fi
      fi
      if [ "$*" = "exec imp-host impz images list" ]; then
        jq -c . "$IMPD_STATE/images.json"
        exit 0
      fi
      if [ "$*" = "exec imp-host impz info --json" ] && [ -e "$IMPD_STATE/json-only" ]; then
        echo '{"error":{"kind":"usage","message":"unknown flag --json for info (see --help)"}}' >&2
        exit 2
      fi
      if [ -s "$IMPD_STATE/version" ] && { [ "$*" = "exec imp-host impz info --json" ] ||
        { [ "$*" = "exec imp-host impz info" ] && [ -e "$IMPD_STATE/json-only" ]; }; }; then
        jq -Rc '{version: .}' "$IMPD_STATE/version"
        exit 0
      fi
      if [ "$*" = "exec imp-host impz info" ] && [ -s "$IMPD_STATE/version" ]; then
        printf 'version     %s\n' "$(cat "$IMPD_STATE/version")"
        exit 0
      fi
      if [ "$*" = "container inspect --format {{.Id}} imp-host" ]; then
        id=
        if [ -f "$IMPD_STATE/container-ids" ]; then
          id=$(head -n 1 "$IMPD_STATE/container-ids")
          if [ "$(wc -l < "$IMPD_STATE/container-ids")" -gt 1 ]; then
            tail -n +2 "$IMPD_STATE/container-ids" > "$IMPD_STATE/container-ids.new"
            mv "$IMPD_STATE/container-ids.new" "$IMPD_STATE/container-ids"
          fi
        fi
        if [ -z "$id" ]; then
          echo 'Error: no such container "imp-host"' >&2
          exit 125
        fi
        echo "$id"
        exit 0
      fi
      echo "unexpected: $*" >&2
      exit 97
    '';
  }
)
