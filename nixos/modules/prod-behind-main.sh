# shellcheck shell=bash
# Records how far the prod apply lags behind main, as node-exporter textfile metrics in
# $TEXTFILE_DIR/prod_behind_main.prom, which the Grafana rules ProdBehindMain and
# ProdBehindMainStale read. It keeps a clone of $REPO_URL in $STATE_DIR/cloud, and fetches main and
# the deployed/prod tag without a credential. prod_unapplied_commit_timestamp_seconds is the commit
# time of the oldest commit after deployed/prod that changes a Pulumi input: a path that
# $PULUMI_INPUTS_FILE lists, the list that scripts/decide-prod-apply.sh reads too.
# With no such commit, the file holds no sample of it. prod_behind_main_last_check_timestamp_seconds
# is when the run ended. A fetch that fails exits with git's status and leaves the file as it was,
# so ProdBehindMainStale fires once the checks keep failing.
#
# The file is written in $STAGING_DIR, which only root can write, and moved into $TEXTFILE_DIR in
# one rename. mv never falls back to a copy, so a staging folder on another mount fails the run.
#
# Inputs, set by the module: REPO_URL, STATE_DIR, STAGING_DIR, TEXTFILE_DIR and PULUMI_INPUTS_FILE.
set -euo pipefail

clone="$STATE_DIR/cloud"
if [ ! -d "$clone/.git" ]; then
  rm -rf "$clone"
  git clone -q --no-checkout "$REPO_URL" "$clone"
  git -C "$clone" config maintenance.auto false
fi
git -C "$clone" fetch -q --force origin main 'refs/tags/deployed/prod:refs/tags/deployed/prod'

mapfile -t pulumi_inputs < "$PULUMI_INPUTS_FILE"

# --full-history, as the release's apply decision reads it. sed reads the whole list, so a long
# backlog never closes git's pipe early under pipefail.
oldest=$(git -C "$clone" log --full-history --reverse --format=%ct 'deployed/prod..origin/main' -- \
  "${pulumi_inputs[@]}" | sed -n '1p')

tmp=$(mktemp -p "$STAGING_DIR" .prod_behind_main.XXXXXX)
{
  if [ -n "$oldest" ]; then
    echo '# HELP prod_unapplied_commit_timestamp_seconds The commit time of the oldest commit on main that changes a Pulumi input and deployed/prod lacks.'
    echo '# TYPE prod_unapplied_commit_timestamp_seconds gauge'
    echo "prod_unapplied_commit_timestamp_seconds $oldest"
  fi
  echo '# HELP prod_behind_main_last_check_timestamp_seconds When the check of the prod apply against main last ended.'
  echo '# TYPE prod_behind_main_last_check_timestamp_seconds gauge'
  echo "prod_behind_main_last_check_timestamp_seconds $(date +%s)"
} > "$tmp"
chmod 0644 "$tmp"
if ! mv --no-copy -T "$tmp" "$TEXTFILE_DIR/prod_behind_main.prom"; then
  rm -f "$tmp"
  echo "prod-behind-main: recording the lag in $TEXTFILE_DIR failed" >&2
  exit 1
fi
