# shellcheck shell=bash
# Keep a read-only checkout of the skills repo at each commit that hq's recipes may pin, as
# $STATE_DIR/<commit>/, for the atc daemon to hand to the agent sessions it starts.
#
# - A bare clone at $STATE_DIR/.repo.git fetches $BRANCH from $REPO_URL.
# - It keeps every commit on $BRANCH whose committer date is within the last $KEEP_DAYS days, and
#   the newest $KEEP_NEWEST commits, whatever their age.
# - Each kept commit with no folder gets one: `git archive` unpacks into a temporary folder beside
#   the others, and a rename gives it the commit's name only when the unpack succeeded, so a
#   half-written folder never holds a commit's name. Folders are 0555, and files 0444, or 0555 when
#   the repo marks them executable.
# - Each folder named for a full commit hash that is not kept goes. Nothing else under $STATE_DIR
#   does, apart from $STATE_DIR/.exporting, which holds the temporary folders of an earlier run that
#   did not finish.
#
# A failed fetch changes no folder and fails the run. A commit whose unpack fails leaves no folder,
# and the run goes on to the others, then fails.
repo="$STATE_DIR/.repo.git"

if [ ! -d "$repo" ]; then
  git init --quiet --bare "$repo"
fi

git -C "$repo" fetch --quiet --no-tags --force "$REPO_URL" "+refs/heads/$BRANCH:refs/heads/$BRANCH"

# the temporary folders of an earlier run that stopped before its rename
exporting="$STATE_DIR/.exporting"
if [ -d "$exporting" ]; then
  chmod -R u+w "$exporting"
  rm -rf "$exporting"
fi
mkdir "$exporting"

since=$(($(date +%s) - KEEP_DAYS * 86400))
kept=$(git -C "$repo" log --date-order --format='%H %ct' "refs/heads/$BRANCH" |
  awk -v since="$since" -v newest="$KEEP_NEWEST" 'NR <= newest || $2 >= since { print $1 }')

failed=0

for commit in $kept; do
  if [ -d "$STATE_DIR/$commit" ]; then
    continue
  fi

  folder=$(mktemp -d "$exporting/XXXXXX")

  if git -C "$repo" archive --format=tar "$commit" | tar -x -C "$folder" --no-same-permissions &&
    find "$folder" -type f -perm -u+x -exec chmod 0555 {} + &&
    find "$folder" -type f ! -perm -u+x -exec chmod 0444 {} + &&
    find "$folder" -mindepth 1 -type d -exec chmod 0555 {} + &&
    mv -T "$folder" "$STATE_DIR/$commit" &&
    chmod 0555 "$STATE_DIR/$commit"; then
    echo "boxxy-skills: kept $commit"
  else
    echo "boxxy-skills: could not export $commit" >&2
    chmod -R u+w "$folder"
    rm -rf "$folder"
    failed=1
  fi
done

for folder in "$STATE_DIR"/*; do
  name=$(basename "$folder")

  case "$name" in
    *[!0-9a-f]* | "") continue ;;
  esac

  if [ "${#name}" -ne 40 ] || [ ! -d "$folder" ] || grep -qx "$name" <<< "$kept"; then
    continue
  fi

  chmod -R u+w "$folder"
  rm -rf "$folder"
  echo "boxxy-skills: removed $name"
done

rmdir "$exporting"

exit "$failed"
