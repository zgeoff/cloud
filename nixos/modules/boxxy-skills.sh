# shellcheck shell=bash
# Keep a read-only checkout of the skills repo at each commit that hq's recipes may pin, as
# $STATE_DIR/<commit>/, for the atc daemon to hand to the agent sessions it starts.
#
# - A bare clone at $STATE_DIR/.repo.git fetches $BRANCH from $REPO_URL.
# - It keeps every commit on $BRANCH whose committer date is within the last $KEEP_DAYS days, and
#   the newest $KEEP_NEWEST commits, whatever their age.
# - Each kept commit with no folder gets one: `git archive` unpacks into $STATE_DIR/.export-<commit>,
#   which takes its final modes there, and a rename gives it the commit's name only when the unpack
#   succeeded, so a half-written or still-writable folder never holds a commit's name. The rename
#   stays in one folder, because renaming a read-only folder into another folder needs write access
#   to it. Folders are 0555, and files 0444, or 0555 when the repo marks them executable.
# - $STATE_DIR/current links to the folder of the newest commit on $BRANCH, which the daemon reads for
#   each session that boxxy didn't start. A rename puts each link in place, so a reader finds the old
#   folder or the new one.
# - Each folder named for a full commit hash that is not kept goes, unless current links to it, and so
#   does each .export-<full commit hash> folder, which an earlier run left when it stopped before its rename.
#   Nothing else under $STATE_DIR does.
#
# A failed fetch changes no folder and fails the run. A commit whose unpack fails leaves no folder,
# and the run goes on to the others, then fails.
repo="$STATE_DIR/.repo.git"

if [ ! -d "$repo" ]; then
  git init --quiet --bare "$repo"
fi

git -C "$repo" fetch --quiet --no-tags --force "$REPO_URL" "+refs/heads/$BRANCH:refs/heads/$BRANCH"

is_commit() {
  case "$1" in
    *[!0-9a-f]* | "") return 1 ;;
  esac
  [ "${#1}" -eq 40 ]
}

remove_folder() {
  chmod -R u+w "$1"
  rm -rf "$1"
}

# the unpacks of an earlier run that stopped before its rename
for folder in "$STATE_DIR"/.export-*; do
  if [ -d "$folder" ] && is_commit "${folder##*/.export-}"; then
    remove_folder "$folder"
  fi
done

since=$(($(date +%s) - KEEP_DAYS * 86400))
kept=$(git -C "$repo" log --date-order --format='%H %ct' "refs/heads/$BRANCH" |
  awk -v since="$since" -v newest="$KEEP_NEWEST" 'NR <= newest || $2 >= since { print $1 }')

failed=0

for commit in $kept; do
  if [ -d "$STATE_DIR/$commit" ]; then
    continue
  fi

  folder="$STATE_DIR/.export-$commit"
  mkdir "$folder"

  if git -C "$repo" archive --format=tar "$commit" | tar -x -C "$folder" --no-same-permissions &&
    find "$folder" -type f -perm -u+x -exec chmod 0555 {} + &&
    find "$folder" -type f ! -perm -u+x -exec chmod 0444 {} + &&
    find "$folder" -type d -exec chmod 0555 {} + &&
    mv -T "$folder" "$STATE_DIR/$commit"; then
    echo "boxxy-skills: kept $commit"
  else
    echo "boxxy-skills: could not export $commit" >&2
    remove_folder "$folder"
    failed=1
  fi
done

newest=${kept%%$'\n'*}
if [ -d "$STATE_DIR/$newest" ]; then
  ln -sfn "$newest" "$STATE_DIR/.current"
  mv -T "$STATE_DIR/.current" "$STATE_DIR/current"
fi

for folder in "$STATE_DIR"/*; do
  name=$(basename "$folder")

  if ! is_commit "$name" || [ ! -d "$folder" ] || [ "$folder" -ef "$STATE_DIR/current" ] || grep -qx "$name" <<< "$kept"; then
    continue
  fi

  remove_folder "$folder"
  echo "boxxy-skills: removed $name"
done

exit "$failed"
