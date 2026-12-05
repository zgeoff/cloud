# shellcheck shell=bash
# run_promtool_test <config dir> <test file>: runs `promtool test rules` on <test file>, a name inside
# <config dir>, with <config dir> as the working directory, so the test's rule files resolve beside
# it. It prints promtool's output and returns its exit status. promtool is the one from the
# Prometheus release that kube-prometheus-stack's values pin for the chart version in
# infra/observability/metrics-chart.ts, which scripts/install-alert-tools.ts installs, so the test
# needs no Docker.
# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/alert-tools.sh"

run_promtool_test() {
  use_alert_tools || return 1
  (cd "$1" && promtool test rules "$2")
}
