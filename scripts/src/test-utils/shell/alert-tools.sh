# shellcheck shell=bash
# use_alert_tools: puts the pinned promtool, amtool and Helm that scripts/install-alert-tools.ts
# installs on PATH, and fails the suite when one is missing: it never falls back to a copy on the
# caller's PATH. The offline alert checks run these binaries and no Docker: bun run check:alerts
# installs them first, and `bun scripts/install-alert-tools.ts` does the same by hand.
use_alert_tools() {
  local dir="${ALERT_TOOLS_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/cloud-alert-tools}" bin tool
  # absolute, so the PATH entry still resolves after a test changes folder
  bin="$(cd "$dir/bin" 2> /dev/null && pwd)" || {
    echo "use_alert_tools: $dir/bin is missing; run bun scripts/install-alert-tools.ts" >&2
    return 1
  }
  for tool in promtool amtool helm; do
    if [ ! -x "$bin/$tool" ]; then
      echo "use_alert_tools: $bin/$tool is missing; run bun scripts/install-alert-tools.ts" >&2
      return 1
    fi
  done
  PATH="$bin:$PATH"
}
