# shellcheck shell=bash
# Mints a read-only installation token of the zgeoff-agents GitHub App and publishes it for the
# atc daemon's git credential helper (atc-git-credential.sh). The atc-github-token unit runs it on a
# timer. It reads the App's client_id, installation_id and private_key from the JSON file that
# systemd passes in as the credential `app`, and needs TOKEN_DIR, the directory it publishes `token`
# in, and API_URL, GitHub's API.
#
# Neither the key nor the signed JWT goes on a command line, where another process could read it:
# openssl reads the key through a pipe, and curl reads the Authorization header on its stdin. curl
# talks only HTTPS and follows no redirect. The script publishes a token only from a 201 answer
# whose permissions are exactly contents and metadata read, and logs a local reason, never the
# answer's body. On any failure it keeps the token already published, which lasts its hour.
set -euo pipefail

fail() {
  echo "atc-github-token: $*" >&2
  exit 1
}

encode_base64url() {
  openssl base64 -A | tr '+/' '-_' | tr -d '='
}

app="$CREDENTIALS_DIRECTORY/app"

client_id=$(jq -er '.client_id | select(type == "string" and . != "")' "$app") ||
  fail "the App file holds no client_id"
installation_id=$(jq -er '.installation_id | tostring | select(test("^[0-9]+$"))' "$app") ||
  fail "the App file holds no numeric installation_id"
jq -e '.private_key | type == "string" and . != ""' "$app" > /dev/null ||
  fail "the App file holds no private_key"

now=$(date +%s)
header=$(printf '%s' '{"alg":"RS256","typ":"JWT"}' | encode_base64url)
# GitHub refuses a JWT that lives past 10 minutes, and backdating iat covers a slow clock
payload=$(jq -cn --arg iss "$client_id" --argjson iat "$((now - 60))" --argjson exp "$((now + 540))" \
  '{iat: $iat, exp: $exp, iss: $iss}' | encode_base64url)
signature=$(printf '%s.%s' "$header" "$payload" |
  openssl dgst -sha256 -binary -sign <(jq -r '.private_key' "$app") | encode_base64url) ||
  fail "openssl could not sign the JWT with the App's key"

answer=$(mktemp)
trap 'rm -f "$answer"' EXIT

curl_status=0
http_status=$(printf 'Authorization: Bearer %s.%s.%s\n' "$header" "$payload" "$signature" |
  curl --disable --silent --show-error --proto =https --connect-timeout 10 --max-time 30 \
    --header @- \
    --header 'Accept: application/vnd.github+json' \
    --header 'Content-Type: application/json' \
    --header 'X-GitHub-Api-Version: 2022-11-28' \
    --data '{"permissions":{"contents":"read","metadata":"read"}}' \
    --output "$answer" --write-out '%{http_code}' \
    "$API_URL/app/installations/$installation_id/access_tokens") || curl_status=$?
unset signature

[ "$curl_status" -eq 0 ] || fail "the token request failed: curl exited $curl_status"
[ "$http_status" = 201 ] || fail "GitHub answered the token request with HTTP $http_status"
# one slurp, so every check reads the same JSON value
jq -se 'length == 1 and (.[0] | type == "object")' "$answer" > /dev/null 2>&1 ||
  fail "the answer is not one JSON object; nothing published"
jq -e '.permissions == {"contents": "read", "metadata": "read"}' "$answer" > /dev/null ||
  fail "GitHub granted other permissions than contents and metadata read; nothing published"
token=$(jq -er '.token | select(type == "string" and test("^[A-Za-z0-9_.-]+$"))' "$answer") ||
  fail "the answer holds no token; nothing published"
expires_at=$(jq -er '.expires_at | fromdateiso8601' "$answer" 2> /dev/null) ||
  fail "the answer holds no expiry; nothing published"
[ "$expires_at" -gt "$(date +%s)" ] || fail "the answer holds an expired token; nothing published"

published=$(mktemp "$TOKEN_DIR/.token.XXXXXX")
trap 'rm -f "$answer" "$published"' EXIT
printf '%s\n' "$token" > "$published"
unset token
chmod 0440 "$published"
# -T: a directory in the way fails the move instead of taking the file inside it
mv -T "$published" "$TOKEN_DIR/token"
echo "atc-github-token: published a token that expires at $(date -u -d "@$expires_at" +%Y-%m-%dT%H:%M:%SZ)"
