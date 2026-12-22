import { createStubBin } from '@zgeoff/testing/bin';
import type { StubBin } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

export interface StubChecksDockerOptions {
  // what `nix eval --raw` prints for the flake's check names
  readonly checks?: string;

  // each fails that nix call: it prints the text on stderr and exits 1
  readonly evalError?: string;
  readonly derivationError?: string;
  readonly buildError?: string;

  // where each derivation call leaves a copy of the folder mounted at /src
  readonly sourceCopy?: string;

  // the file `nix-store -qR` prints, one store path per line
  readonly closureFile?: string;

  // the file `nix path-info --json` prints, whose references the copy checks
  readonly pathInfoFile?: string;
}

const answers = `case "$*" in
  "run "*" eval --raw path:/src?dir=nixos#checks.x86_64-linux --apply "*)
    if [ -n "$eval_error" ]; then echo "$eval_error" >&2; exit 1; fi
    printf '%s' "$checks"
    ;;
  "run "*" path-info --derivation "*)
    src=""
    for arg in "$@"; do
      case "$arg" in *":/src:ro") src="\${arg%:/src:ro}" ;; esac
    done
    if [ -n "$source_copy" ]; then
      rm -rf "$source_copy"
      cp -R "$src" "$source_copy"
    fi
    if [ -n "$derivation_error" ]; then echo "$derivation_error" >&2; exit 1; fi
    for arg in "$@"; do
      case "$arg" in
        "path:/src?dir=nixos#checks.x86_64-linux."*)
          echo "/nix/store/00000000000000000000000000000000-\${arg#path:/src?dir=nixos#checks.x86_64-linux.}.drv"
          ;;
      esac
    done
    ;;
  "run "*" build --no-link -L "*)
    if [ -n "$build_error" ]; then echo "$build_error" >&2; exit 1; fi
    ;;
  "run "*" nix-store -qR --include-outputs "*)
    cat "$closure"
    ;;
  "run "*" path-info --json --stdin")
    cat > /dev/null
    cat "$path_info"
    ;;
  "run "*" copy --no-recursive --stdin --to file:///cache?compression=zstd")
    cache=""
    for arg in "$@"; do
      case "$arg" in *":/cache") cache="\${arg%:/cache}" ;; esac
    done
    mapfile -t paths
    for path in "\${paths[@]}"; do
      references=()
      if [ -n "$path_info" ]; then
        mapfile -t references < <(jq -r --arg path "$path" '.[$path].references // [] | .[]' "$path_info")
      fi
      for reference in "\${references[@]}"; do
        name="\${reference#/nix/store/}"
        if ! printf '%s\\n' "\${paths[@]}" | grep -qxF "$reference" && [ ! -f "$cache/\${name%%-*}.narinfo" ]; then
          echo "error: cannot add '$path' to the binary cache because the reference '$reference' is not valid" >&2
          exit 1
        fi
      done
    done
    printf 'StoreDir: /nix/store\\n' > "$cache/nix-cache-info"
    for path in "\${paths[@]}"; do
      name="\${path#/nix/store/}"
      printf 'StorePath: %s\\n' "$path" > "$cache/\${name%%-*}.narinfo"
    done
    ;;
  *)
    echo "unexpected: $*" >&2
    exit 97
    ;;
esac
`;

// Stands in for the docker that the NixOS checks' scripts run Nix in; needs cat, cp, grep, jq and
// rm. Its nix calls exit 1 on failure, as nix 2.35.2 did in the pinned image (checked 2026-10-08,
// 10-15 and 10-28); the copy refuses a path whose reference the cache lacks, as that nix does.
export function createStubChecksDocker(
  directory: string,
  options: StubChecksDockerOptions = {},
): StubBin {
  const settings = [
    ['checks', options.checks],
    ['eval_error', options.evalError],
    ['derivation_error', options.derivationError],
    ['build_error', options.buildError],
    ['source_copy', options.sourceCopy],
    ['closure', options.closureFile],
    ['path_info', options.pathInfoFile],
  ].map(([name, value]) => `${name}=${toShellArg(value ?? '')}`);

  return createStubBin(directory, 'docker', {
    script: ['#!/bin/bash', ...settings, answers].join('\n'),
  });
}
