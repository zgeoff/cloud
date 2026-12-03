# shellcheck shell=bash
# use_alert_tools: puts the pinned promtool, amtool and Helm that scripts/install-alert-tools.sh
# installs on PATH, and fails the suite when one is missing. The offline alert checks run these
# binaries and no Docker: bun run check:alerts installs them first, and
# `bash scripts/install-alert-tools.sh` does the same by hand.
use_alert_tools() {
  local bin="${ALERT_TOOLS_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/cloud-alert-tools}/bin" tool
  for tool in promtool amtool helm; do
    if [ ! -x "$bin/$tool" ]; then
      echo "use_alert_tools: $bin/$tool is missing; run bash scripts/install-alert-tools.sh" >&2
      return 1
    fi
  done
  PATH="$bin:$PATH"
}
