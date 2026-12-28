# shellcheck shell=bash
# Records how far the prod apply lags behind main, as node-exporter textfile metrics in
# $TEXTFILE_DIR/prod_behind_main.prom, which the Grafana rules ProdBehindMain and
# ProdBehindMainStale read. It keeps a clone of $REPO_URL in $STATE_DIR/cloud, and fetches main and
# the deployed/prod tag without a credential. prod_unapplied_commit_timestamp_seconds is the commit
# time of the oldest commit after deployed/prod that changes a Pulumi input: a path under infra,
# deploy, provider, sdk or packages/topology, the paths that scripts/decide-prod-apply.sh counts.
# With no such commit, the file holds no sample of it. prod_behind_main_last_check_timestamp_seconds
# is when the run ended. A fetch that fails exits with git's status and leaves the file as it was,
# so ProdBehindMainStale fires once the checks keep failing.
#
# Inputs, set by the module: REPO_URL, STATE_DIR and TEXTFILE_DIR.
set -euo pipefail

clone="$STATE_DIR/cloud"
if [ ! -d "$clone/.git" ]; then
  rm -rf "$clone"
  git clone -q --no-checkout "$REPO_URL" "$clone"
  git -C "$clone" config maintenance.auto false
fi
git -C "$clone" fetch -q --force origin main 'refs/tags/deployed/prod:refs/tags/deployed/prod'

# --full-history, as the release's apply decision reads it. sed reads the whole list, so a long
# backlog never closes git's pipe early under pipefail.
oldest=$(git -C "$clone" log --full-history --reverse --format=%ct 'deployed/prod..origin/main' -- \
  infra deploy provider sdk packages/topology | sed -n '1p')

tmp=$(mktemp -p "$STATE_DIR" .prod_behind_main.XXXXXX)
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
mv -T "$tmp" "$TEXTFILE_DIR/prod_behind_main.prom"
