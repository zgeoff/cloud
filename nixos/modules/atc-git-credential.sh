# shellcheck shell=bash
# A git credential helper for https://github.com: on `get` it answers with the token that the
# atc-github-token unit publishes, as GitHub takes an App installation token. With no token
# published it answers nothing, so git fails as it would with no helper. It stores and erases
# nothing. The module puts token_file above this text.
if [ "${1-}" != get ]; then
  exit 0
fi
# git writes the request's attributes on stdin; none changes the answer
cat > /dev/null
# shellcheck disable=SC2154 # the module sets token_file above this text
token=$(cat -- "$token_file" 2> /dev/null) || exit 0
if [ -z "$token" ]; then
  exit 0
fi
printf 'username=x-access-token\npassword=%s\n' "$token"
