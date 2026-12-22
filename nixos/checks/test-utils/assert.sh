# shellcheck shell=bash
# The asserts every NixOS check's cases can call: render-cases.nix makes this file the first one the
# runner sources. Each prints what it expected and what it got, and returns 1.
# nixos/checks/test-utils-check.nix tests them.

# assert_equal <actual> <expected>: fails unless the two strings are the same
assert_equal() {
  if [[ "$1" != "$2" ]]; then
    printf -- '-- values do not equal --\nexpected : %s\nactual   : %s\n' "$2" "$1" >&2
    return 1
  fi
}

# assert <command> <arg>...: fails unless the command succeeds
assert() {
  # no local here: it would hide a variable of the same name from the command
  "$@" || {
    printf -- '-- assertion failed --\nexpression : %s\nexpected : exit status 0\nactual   : exit status %s\n' "$*" "$?" >&2
    return 1
  }
}

# assert_within <low> <value> <high>: fails unless the value is a whole number from low to high
assert_within() {
  if ! [[ "$2" =~ ^[0-9]+$ ]] || ! [ "$2" -ge "$1" ] || ! [ "$2" -le "$3" ]; then
    printf -- '-- value is out of range --\nexpected : a whole number from %s to %s\nactual   : %s\n' "$1" "$3" "$2" >&2
    return 1
  fi
}
