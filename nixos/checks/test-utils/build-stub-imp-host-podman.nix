# A stand-in podman for the preview-image script (nixos/modules/preview-image.sh), the host build
# lag check (nixos/modules/host-build-lag.sh) and the agent image build
# (nixos/modules/agent-image-build.sh): it answers their impd calls through
# `podman exec imp-host impz`, `podman exec imp-host curl` and the reads of the container's files
# that the agent image build makes, from a state directory, $IMPD_STATE,
# and records each call's argv as one JSON line in $IMPD_STATE/calls.
#
#   PODMAN=<this> IMPD_STATE=/tmp/impd preview-image
#
# The state directory holds:
#   - images.json, impd's images as `impz images list` prints them: an array of objects;
#   - unreachable, optional: a count of `exec imp-host` calls still to fail, each as podman fails
#     an exec while the imp-host container does not exist, which the stand-in counts down;
#   - starting, optional: a count of /health calls still to answer ready false, once unreachable
#     has none left, which the stand-in counts down;
#   - unauthorized, optional: a count of calls still to fail once unreachable has none left, each
#     as impz fails a call that impd refuses with 401, which the stand-in counts down;
#   - add-error, optional: a message the next `images add` fails with, as impz fails a call;
#   - script-error, optional: a message the next `exec -i imp-host sh -s` fails with, with status
#     125, as podman fails an exec in a container that stops;
#   - version, optional: the imp version that `impz info` and `impz info --json` print;
#   - json-only, optional: when it exists, impz answers as from its new command layout on:
#     `impz info` prints JSON, and --json is an unknown flag, which exits 2 with its error as JSON;
#   - stale-view, optional: when it exists, every `exec imp-host impz` call that passes no
#     `-e HOME=<home>` fails as impz fails a call that impd refuses with 401, as real Podman's exec
#     does from a mount namespace made before the container started (preview-image-vm.nix shows it);
#   - container, optional: a directory that stands for the imp-host container's filesystem, which
#     `exec imp-host cat`, `exec imp-host stat` and `exec -i imp-host sh -s` read;
#   - container-ids, optional: the imp-host container's ID at each inspect, one per line, which
#     stands for a container that a later inspect finds recreated; an empty line stands for no
#     container.
#
# `exec imp-host impz images list` prints images.json on one line. `exec imp-host impz images add
# <ref> --name <name>` points <name> at <ref> in images.json, in place of any image of that name and
# with that image's pin, and prints the image on one line. `exec imp-host impz images pin <name>`
# pins the image of that name and prints {}, or fails with the code NOT_FOUND when images.json holds
# none. Each failure of impz is one line of JSON on stderr. `exec imp-host impz info`, with a version
# file, prints the first line of the old `impz info`, the version, its label padded to 12 characters,
# and no other line, and `exec imp-host impz info --json` prints a JSON object that holds only the
# version.
# `exec imp-host curl -sS --max-time 5 http://127.0.0.1:7070/health` prints impd's /health body,
# with ready false while starting counts down and ready true after. `exec -i imp-host sh -s --
# <path>...` runs dash, the sh of Debian and so of imp-host, on the script on stdin, with each
# absolute path argument moved under container/, and prints what it prints, or fails with the
# message of script-error when that file exists. An exec whose first options are `-e HOME=<home>`
# is answered as the same exec without them. `exec imp-host cat <path>` prints container/<path>,
# or fails with "cat: <path>: No such file or directory" and status 1 when it is not a file, and
# `exec imp-host stat -c %a <path>` prints its mode, or fails with "stat: cannot statx '<path>': No
# such file or directory" and status 1 when it is missing. `container inspect --format {{.Id}} imp-host`
# prints the first line of container-ids, and removes it while another line follows, or fails
# with 'Error: no such container "imp-host"' and status 125 without the file or for an empty line.
# Any other call fails with "unexpected: <argv>" and status 97. Without $IMPD_STATE it exits 2.
#
# What it assumes of impz 9, from zgeoff/impz (apps/cli/src/commands/images-command.ts,
# apps/cli/src/cli/build-failure.ts, apps/cli/src/cli/print-failure.ts,
# apps/cli/src/cli/run-action.ts and apps/cli/src/output/format-json.ts): `impz images list` and
# `impz images add` print an image list and one image as JSON on one line, with the fields id, name,
# ref, digest, source, createdAt, sizeBytes and pinned; `impz images pin` prints {}; impz prints a
# refused call as the line {"error":{"kind":"refused","code":<code>,"message":<message>}} on stderr
# and exits 1, with the code UNAUTHORIZED and the message 'unauthorized: set IMP_TOKEN to the token
# from <IMP_DATA_DIR>/token, or run impz login <url>' for a 401 from impd; it prints
# a failed pull of an add with the kind usage and no code, and exits 2. What it assumes of impd and podman, from zgeoff/impz at the flake's
# imp input (services/daemon/src/surface/create-app.ts and
# services/daemon/src/platform/db/images.ts): impd's /health answers
# {"status":"ok","ready":<bool>,"warnings":[...]} to a call with no token; an add under a name that
# exists points the name at the new image and keeps the name's pin. podman prints 'Error: no container with name or ID
# "<name>" found: no such container' and exits 125 for an exec in a container that does not exist,
# and 'Error: no such container "<name>"' and exits 125 for an inspect of a container that does
# not exist (checked against podman 5); an exec exits with the status of the command it runs, whose
# messages here are GNU coreutils'. The id, digest, time and size the stand-in writes are its own, not impd's.
# nixos/checks/test-utils-check.nix tests it.
{ pkgs }:
pkgs.lib.getExe (
  pkgs.writeShellApplication {
    name = "podman-answering-impz";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.gawk
      pkgs.getconf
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
      if [ "$*" = "exec imp-host curl -sS --max-time 5 http://127.0.0.1:7070/health" ]; then
        ready=true
        if [ -s "$IMPD_STATE/starting" ] && [ "$(cat "$IMPD_STATE/starting")" -gt 0 ]; then
          echo $(($(cat "$IMPD_STATE/starting") - 1)) > "$IMPD_STATE/starting"
          ready=false
        fi
        printf '{"status":"ok","ready":%s,"warnings":[]}' "$ready"
        exit 0
      fi
      if [ "$#" -ge 6 ] && [ "$1 $2 $3 $4 $5 $6" = "exec -i imp-host sh -s --" ]; then
        if [ -e "$IMPD_STATE/script-error" ]; then
          cat "$IMPD_STATE/script-error" >&2
          rm "$IMPD_STATE/script-error"
          exit 125
        fi
        shift 6
        paths=()
        for path in "$@"; do
          case $path in
            /*) paths+=("$IMPD_STATE/container$path") ;;
            *) paths+=("$path") ;;
          esac
        done
        exec ${pkgs.dash}/bin/dash -s -- "''${paths[@]}"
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
      if [ "$#" -eq 8 ] && [ "$1 $2 $3 $4 $5" = "exec imp-host impz images add" ] &&
        [ "$7" = --name ]; then
        if [ -e "$IMPD_STATE/add-error" ]; then
          jq -cn --arg message "$(cat "$IMPD_STATE/add-error")" \
            '{error: {kind: "usage", message: $message}}' >&2
          rm "$IMPD_STATE/add-error"
          exit 2
        fi
        image=$(jq -n --arg name "$8" --arg ref "$6" --arg digest "imp-build-$(printf '%s' "$6" | sha256sum | cut -d' ' -f1)" \
          '{id: $name, name: $name, ref: $ref, digest: $digest, source: "oci", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0}')
        image=$(jq --argjson image "$image" '$image + {pinned: (map(select(.name == $image.name) | .pinned == true) | any)}' "$IMPD_STATE/images.json")
        jq --argjson image "$image" '[.[] | select(.name != $image.name)] + [$image]' "$IMPD_STATE/images.json" > "$IMPD_STATE/images.json.new"
        mv "$IMPD_STATE/images.json.new" "$IMPD_STATE/images.json"
        jq -c . <<< "$image"
        exit 0
      fi
      if [ "$#" -eq 6 ] && [ "$1 $2 $3 $4 $5" = "exec imp-host impz images pin" ]; then
        if ! jq -e --arg name "$6" 'any(.[]; .name == $name)' "$IMPD_STATE/images.json" > /dev/null; then
          jq -cn --arg message "image $6 not found" '{error: {kind: "refused", code: "NOT_FOUND", message: $message}}' >&2
          exit 1
        fi
        jq --arg name "$6" 'map(if .name == $name then .pinned = true else . end)' "$IMPD_STATE/images.json" > "$IMPD_STATE/images.json.new"
        mv "$IMPD_STATE/images.json.new" "$IMPD_STATE/images.json"
        echo '{}'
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
