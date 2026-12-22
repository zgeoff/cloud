#!/usr/bin/env bash
# Lint one kind of file across the repo with tools from the nixpkgs that nixos/flake.lock pins,
# run in the pinned Nix image (scripts/nix-image.sh), so CI and lefthook run the same versions and
# you need no local install of any of them:
#
#   bash scripts/lint.sh nix       # nixfmt --check and deadnix --fail over nixos/
#   bash scripts/lint.sh py        # ruff check and ruff format --check over the .py files
#
# The files are the ones git tracks, or that are untracked and not ignored, so a new file is
# linted before it is committed; .claude/ is left out, because repo-sync owns those files. The repo
# mounts read-only at /src, so no tool can change a file. The Docker volume
# LINT_STORE_VOLUME (default cloud-lint-store) keeps the Nix store, and so the tools, between runs.
# It runs every tool of the kind, then exits 1 when any of them failed.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR
source "$here/nix-image.sh"
cd "$here/.."

if [ "$#" -ne 1 ]; then
  echo "usage: lint.sh nix|py" >&2
  exit 2
fi
kind="$1"

volume="${LINT_STORE_VOLUME:-cloud-lint-store}"

# the files git lists for the pathspecs, minus .claude/ and any listed file that is gone
list_files() {
  git ls-files -z --cached --others --exclude-standard --deduplicate -- "$@" |
    while IFS= read -r -d '' file; do
      case "$file" in
        .claude/*) continue ;;
      esac
      if [ -f "$file" ]; then
        printf '%s\n' "$file"
      fi
    done | LC_ALL=C sort
}

# run_tool <package…> -- <command…>: runs the command with the nixpkgs packages on PATH
run_tool() {
  local packages=()
  while [ "$1" != -- ]; do
    packages+=("nixpkgs#$1")
    shift
  done
  shift
  docker run --rm -v "$volume:/nix" -v "$PWD:/src:ro" -w /src "$NIX_IMAGE" \
    nix --extra-experimental-features "nix-command flakes" shell --inputs-from path:/src/nixos \
    "${packages[@]}" -c "$@"
}

case "$kind" in
  nix) mapfile -t files < <(list_files ':(glob)nixos/**/*.nix') ;;
  py) mapfile -t files < <(list_files ':(glob)**/*.py') ;;
  *)
    echo "usage: lint.sh nix|py" >&2
    exit 2
    ;;
esac

if [ "${#files[@]}" -eq 0 ]; then
  echo "lint.sh: no $kind files to lint" >&2
  exit 1
fi

failed=0
case "$kind" in
  nix)
    run_tool nixfmt -- nixfmt --check "${files[@]}" || failed=1
    run_tool deadnix -- deadnix --fail "${files[@]}" || failed=1
    ;;
  py)
    run_tool ruff -- ruff check --no-cache "${files[@]}" || failed=1
    run_tool ruff -- ruff format --check --no-cache "${files[@]}" || failed=1
    ;;
esac
exit "$failed"
