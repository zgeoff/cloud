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
#   - images.json, impd's images as `impz image ls --json` prints them: an array of objects;
#   - unreachable, optional: a count of `exec imp-host` calls still to fail, each as podman fails
#     an exec while the imp-host container does not exist, which the stand-in counts down;
#   - starting, optional: a count of /health calls still to answer ready false, once unreachable
#     has none left, which the stand-in counts down;
#   - unauthorized, optional: a count of calls still to fail once unreachable has none left, each
#     as impz fails a call that impd refuses with 401, which the stand-in counts down;
#   - add-error, optional: a message the next `image add` fails with, as impz fails a call;
#   - next-cli, optional: when it exists, impz answers as the release after 9.0.0-rc.7 does;
#   - script-error, optional: a message the next `exec -i imp-host sh -s` fails with, with status
#     125, as podman fails an exec in a container that stops;
#   - version, optional: the imp version that `impz info` and `impz info --json` print;
#   - stale-view, optional: when it exists, every `exec imp-host impz` call that passes no
#     `-e HOME=<home>` fails as impz fails a call that impd refuses with 401, as real Podman's exec
#     does from a mount namespace made before the container started (preview-image-vm.nix shows it);
#   - container, optional: a directory that stands for the imp-host container's filesystem, which
#     `exec imp-host cat`, `exec imp-host stat` and `exec -i imp-host sh -s` read;
#   - container-ids, optional: the imp-host container's ID at each inspect, one per line, which
#     stands for a container that a later inspect finds recreated; an empty line stands for no
#     container.
#
# `exec imp-host impz image ls --json` prints images.json, pretty-printed. `exec imp-host impz
# image add <ref> --name <name> --json` points <name> at <ref> in images.json, in place of any
# image of that name and with that image's pin, and prints the image. `exec imp-host impz image pin
# <name>` pins the image of that name and prints nothing, or fails with "impz: NOT_FOUND: image <name> not
# found" when images.json holds none. `exec imp-host impz create --help` fails with status 1, and
# neither it nor its answer below counts down unauthorized.
#
# With next-cli, `impz create --help` prints a usage line and exits 0, and the image calls are
# `images list`, `images add <ref> --name <name>` and `images pin <name>`, which prints {}. Each
# prints its JSON on one line, and the older names fail as unexpected. A failed call prints one line,
# {"error":{"kind","code","message"}}, and exits 1, except the add that add-error fails, which has
# the kind usage and no code, and exits 2.
# With a version file, `exec imp-host impz info` prints the first line of `impz info`, the version,
# its label padded to 12 characters, and no other line, and `exec imp-host impz info --json` prints a
# JSON object that holds only the version. With next-cli too, `impz info` prints that JSON, and --json
# is an unknown flag, which exits 2 with its error as JSON.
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
# What it assumes of podman and impd, from zgeoff/impz at the flake's imp input
# (apps/cli/src/commands/image.ts, apps/cli/src/run-action.ts,
# services/daemon/src/images/create-image-writer.ts and services/daemon/src/surface/create-app.ts):
# impd's /health answers {"status":"ok","ready":<bool>,"warnings":[...]} to a call with no token;
# `impz image ls --json` and `impz image add --json` print JSON.stringify(value, null, 2) of an
# image list and of one image, with the fields id, name, ref, digest, source, createdAt, sizeBytes and pinned; impz prints a failure as one line,
# `impz: <message>`, and exits 1, with the message 'unauthorized: set IMP_TOKEN to the token from
# <IMP_DATA_DIR>/token, or run impz login <url>' for a 401 from impd; an add under a name that
# exists points the name at the new image and keeps the name's pin
# (services/daemon/src/platform/db/images.ts). podman prints 'Error: no container with name or ID
# "<name>" found: no such container' and exits 125 for an exec in a container that does not exist,
# and 'Error: no such container "<name>"' and exits 125 for an inspect of a container that does
# not exist (checked against podman 5); an exec exits with the status of the command it runs, whose
# messages here are GNU coreutils'. The id, digest, time and size the stand-in writes are its own, not impd's.
# With next-cli it assumes what zgeoff/impz has after 9.0.0-rc.7, in
# apps/cli/src/commands/images-command.ts and apps/cli/src/cli/print-failure.ts.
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
      next_cli=
      json_format=(.)
      if [ -e "$IMPD_STATE/next-cli" ]; then
        next_cli=1
        json_format=(-c .)
      fi
      fail_impz() {
        if [ -n "$next_cli" ]; then
          jq -cn --arg code "$1" --arg message "$3" '{error: {kind: "refused", code: $code, message: $message}}' >&2
        else
          echo "impz: $2$3" >&2
        fi
        exit 1
      }
      unauthorized='unauthorized: set IMP_TOKEN to the token from <IMP_DATA_DIR>/token, or run impz login <url>'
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
      if [ "$*" = "exec imp-host impz create --help" ]; then
        if [ -n "$next_cli" ]; then
          echo 'Usage: impz create <name>'
          exit 0
        fi
        echo 'impz: unknown command create' >&2
        exit 1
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
        fail_impz UNAUTHORIZED "" "$unauthorized"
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
          fail_impz UNAUTHORIZED "" "$unauthorized"
        fi
      fi
      if [ -n "$next_cli" ] && [ "$#" -ge 4 ] && [ "$1 $2 $3" = "exec imp-host impz" ]; then
        # the older form of the call, which the answers below match
        case "$# $4 ''${5:-}" in
          "5 images list") set -- exec imp-host impz image ls --json ;;
          "8 images add") set -- "''${@:1:3}" image "''${@:5}" --json ;;
          "6 images pin") set -- "''${@:1:3}" image "''${@:5}" ;;
          *" image "*)
            echo "unexpected: $*" >&2
            exit 97
            ;;
        esac
      fi
      if [ "$*" = "exec imp-host impz image ls --json" ]; then
        jq "''${json_format[@]}" "$IMPD_STATE/images.json"
        exit 0
      fi
      if [ "$*" = "exec imp-host impz info --json" ] && [ -e "$IMPD_STATE/next-cli" ]; then
        echo '{"error":{"kind":"usage","message":"unknown flag --json for info (see --help)"}}' >&2
        exit 2
      fi
      if [ -s "$IMPD_STATE/version" ] && { [ "$*" = "exec imp-host impz info --json" ] ||
        { [ "$*" = "exec imp-host impz info" ] && [ -e "$IMPD_STATE/next-cli" ]; }; }; then
        jq -Rc '{version: .}' "$IMPD_STATE/version"
        exit 0
      fi
      if [ "$*" = "exec imp-host impz info" ] && [ -s "$IMPD_STATE/version" ]; then
        printf 'version     %s\n' "$(cat "$IMPD_STATE/version")"
        exit 0
      fi
      if [ "$#" -eq 9 ] && [ "$1 $2 $3 $4 $5" = "exec imp-host impz image add" ] &&
        [ "$7" = --name ] && [ "$9" = --json ]; then
        if [ -e "$IMPD_STATE/add-error" ]; then
          message=$(cat "$IMPD_STATE/add-error")
          rm "$IMPD_STATE/add-error"
          if [ -n "$next_cli" ]; then
            jq -cn --arg message "$message" '{error: {kind: "usage", message: $message}}' >&2
            exit 2
          fi
          echo "impz: $message" >&2
          exit 1
        fi
        image=$(jq -n --arg name "$8" --arg ref "$6" --arg digest "imp-build-$(printf '%s' "$6" | sha256sum | cut -d' ' -f1)" \
          '{id: $name, name: $name, ref: $ref, digest: $digest, source: "oci", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0}')
        image=$(jq --argjson image "$image" '$image + {pinned: (map(select(.name == $image.name) | .pinned == true) | any)}' "$IMPD_STATE/images.json")
        jq --argjson image "$image" '[.[] | select(.name != $image.name)] + [$image]' "$IMPD_STATE/images.json" > "$IMPD_STATE/images.json.new"
        mv "$IMPD_STATE/images.json.new" "$IMPD_STATE/images.json"
        jq "''${json_format[@]}" <<< "$image"
        exit 0
      fi
      if [ "$#" -eq 6 ] && [ "$1 $2 $3 $4 $5" = "exec imp-host impz image pin" ]; then
        if ! jq -e --arg name "$6" 'any(.[]; .name == $name)' "$IMPD_STATE/images.json" > /dev/null; then
          fail_impz NOT_FOUND "NOT_FOUND: " "image $6 not found"
        fi
        jq --arg name "$6" 'map(if .name == $name then .pinned = true else . end)' "$IMPD_STATE/images.json" > "$IMPD_STATE/images.json.new"
        mv "$IMPD_STATE/images.json.new" "$IMPD_STATE/images.json"
        if [ -n "$next_cli" ]; then
          echo '{}'
        fi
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
