# shellcheck shell=bash
# Mirrors every repo of OWNER that is neither a fork nor archived, as a bare repo under
# MIRROR_DIR/OWNER. The github-mirror unit runs it on a timer (github-mirror.nix). It mints an
# installation token with atc-github-token, which reads the App from the credential `app` and
# publishes the token in TOKEN_DIR, the unit's runtime directory. git reads it from there through a
# credential helper in GIT_CONFIG_GLOBAL, so it goes on no command line and into no remote URL.
# It never deletes a mirror. When GitHub lists another repo under a mirrored name, it moves the
# earlier mirror to MIRROR_DIR/.replaced. A repo that fails leaves the others to run, and the script
# then exits 1.
# Only a run with no failure writes the time to MIRROR_DIR/last-success.
set -euo pipefail

log() {
  echo "github-mirror: $*" >&2
}

fail() {
  log "$*"
  exit 1
}

# adds the id and name of each repo to mirror to the file $1, from every page of the installation's
# repos
write_repo_names() {
  local names="$1" page=1 seen=0 first_total="" total count curl_status http_status
  local answer="$TOKEN_DIR/listing"

  while :; do
    curl_status=0
    http_status=$(printf 'Authorization: Bearer %s\n' "$(< "$TOKEN_DIR/token")" |
      curl --disable --silent --show-error --proto =https --connect-timeout 10 --max-time 60 \
        --header @- \
        --header 'Accept: application/vnd.github+json' \
        --header 'X-GitHub-Api-Version: 2022-11-28' \
        --output "$answer" --write-out '%{http_code}' \
        "$API_URL/installation/repositories?per_page=100&page=$page") || curl_status=$?
    [ "$curl_status" -eq 0 ] || fail "the listing request failed: curl exited $curl_status"
    [ "$http_status" = 200 ] || fail "GitHub answered the listing request with HTTP $http_status"
    jq -se 'length == 1 and (.[0]
      | (.total_count | type == "number") and (.repositories | type == "array")
        and all(.repositories[]; (.id | type == "number") and (.name | type == "string")
          and (.owner.login | type == "string")
          and (.fork | type == "boolean") and (.archived | type == "boolean")))' \
      "$answer" > /dev/null 2>&1 || fail "page $page of the listing is not a list of repos"

    jq -r --arg owner "$OWNER" '.repositories[]
      | select((.owner.login | ascii_downcase) == ($owner | ascii_downcase))
      | select((.fork or .archived) | not)
      | "\(.id) \(.name)"' "$answer" >> "$names"

    count=$(jq '.repositories | length' "$answer")
    total=$(jq '.total_count' "$answer")
    # a repo removed between two pages moves one that no page then holds; the next run lists again
    first_total=${first_total:-$total}
    [ "$total" = "$first_total" ] || fail "the listing changed between pages, from $first_total to $total repos"
    seen=$((seen + count))
    [ "$seen" -lt "$total" ] || break
    [ "$count" -gt 0 ] || fail "the listing ended after $seen of $total repos"
    page=$((page + 1))
  done
}

# The functions below run as the condition of an `if`, where errexit is off, so each step returns
# its own failure.

# runs a command with a time limit, so one repo that stalls leaves the run its time for the others
run_limited() {
  local status=0

  timeout --kill-after=30s "$GIT_TIME_LIMIT" "$@" || status=$?
  if [ "$status" -eq 124 ]; then
    log "git passed the time limit of $GIT_TIME_LIMIT"
  fi
  return "$status"
}

# brings every ref of the bare repo $1, and its HEAD, to those of $2
write_refs() {
  local repo="$1" url="$2" head

  run_limited git --git-dir="$repo" fetch --quiet --prune --no-write-fetch-head "$url" '+refs/*:refs/*' || return 1
  head=$(run_limited git ls-remote --symref "$url" HEAD) || return 1
  head=$(sed -n 's|^ref: \(refs/heads/.*\)\tHEAD$|\1|p' <<< "$head") || return 1
  if [ -n "$head" ]; then
    git --git-dir="$repo" symbolic-ref HEAD "$head" || return 1
  fi
}

# runs git fsck on the mirror $1 when its last passing one is a week old, or it has none
check_mirror() {
  local stamp="$1/github-mirror-fsck" now last=0

  now=$(date +%s) || return 1
  if [ -f "$stamp" ]; then
    last=$(< "$stamp")
  fi
  [[ "$last" =~ ^[0-9]+$ ]] || last=0
  [ $((now - last)) -ge 604800 ] || return 0

  run_limited git --git-dir="$1" fsck --no-progress --no-dangling >&2 || return 1
  echo "$now" > "$stamp" || return 1
}

# moves the mirror $1, of a repo whose name another repo now has, out of the way of the new one
write_replaced() {
  local mirror="$1" id="" destination

  if [ -f "$mirror/github-mirror-id" ]; then
    id=$(< "$mirror/github-mirror-id")
  fi
  [[ "$id" =~ ^[0-9]+$ ]] || id=unknown
  mkdir -p "$MIRROR_DIR/.replaced" || return 1
  # a folder of its own, so a move never lands on an earlier one
  destination=$(mktemp -d "$MIRROR_DIR/.replaced/$id.XXXXXX") || return 1
  mv -T "$mirror" "$destination/${mirror##*/}" || return 1
  log "another repo now has the name of ${mirror##*/}: moved its mirror to $destination"
}

write_mirror() {
  local id="$1" name="$2"
  local mirror="$MIRROR_DIR/$OWNER/$name.git" url="$GIT_URL/$OWNER/$name.git" incoming="$MIRROR_DIR/.incoming/$name.git"

  # the name becomes a path
  if ! [[ "$name" =~ ^[A-Za-z0-9._-]+$ ]] || [ "$name" = . ] || [ "$name" = .. ]; then
    log "GitHub listed a name that is no repo name"
    return 1
  fi

  # a repo's id outlives a rename, and a new repo under an old name has another one
  if [ -e "$mirror" ] && [ -f "$mirror/github-mirror-id" ] && [ "$(< "$mirror/github-mirror-id")" = "$id" ]; then
    write_refs "$mirror" "$url" || return 1
  else
    run_limited git clone --quiet --mirror "$url" "$incoming" || return 1
    echo "$id" > "$incoming/github-mirror-id" || return 1
    if [ -e "$mirror" ]; then
      write_replaced "$mirror" || return 1
    fi
    mv -T "$incoming" "$mirror" || return 1
  fi

  check_mirror "$mirror"
}

atc-github-token || fail "no token"

names="$TOKEN_DIR/names"
: > "$names"
write_repo_names "$names"
[ -s "$names" ] || fail "the listing holds no repo of $OWNER to mirror"

# another order each run, so slow repos never keep the same ones from their turn
shuf -o "$names" "$names"

# a clone that an earlier run left half made
rm -rf "$MIRROR_DIR/.incoming"
mkdir -p "$MIRROR_DIR/.incoming" "$MIRROR_DIR/$OWNER"

failed=0
while read -r id name <&3; do
  if ! write_mirror "$id" "$name" < /dev/null; then
    log "$name failed"
    failed=$((failed + 1))
  fi
done 3< "$names"

# a mirror that GitHub no longer lists may be the only copy, so it gets its weekly check too
listed=$(cut -d' ' -f2- "$names")
shopt -s nullglob dotglob
for mirror in "$MIRROR_DIR/$OWNER"/*.git "$MIRROR_DIR"/.replaced/*/*.git; do
  name=${mirror##*/}
  if [ "${mirror%/*}" = "$MIRROR_DIR/$OWNER" ] && grep -qxF -- "${name%.git}" <<< "$listed"; then
    continue
  fi
  if ! check_mirror "$mirror"; then
    log "${mirror#"$MIRROR_DIR"/} failed"
    failed=$((failed + 1))
  fi
done

[ "$failed" -eq 0 ] || fail "$failed of the repos failed"

success=$(mktemp "$MIRROR_DIR/.last-success.XXXXXX")
date +%s > "$success"
chmod 0644 "$success"
mv -T "$success" "$MIRROR_DIR/last-success"
log "mirrored $(wc -l < "$names") repos"
