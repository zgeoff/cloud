# shellcheck shell=bash
# start_stub_github_token_api <dir> <network> <container> <image>: starts a stand-in for GitHub's
# installation token endpoint, as the container <container> on the Docker network <network>, under
# the network alias api.github.com, over HTTPS on port 443. It runs <image>'s bun, so <image> must
# carry bun. It returns once the stand-in listens. <dir>/ca.pem then holds the self-signed
# certificate, for the name api.github.com, that it serves. Remove the container when the case ends.
#
# Point a container on <network> at it with NODE_EXTRA_CA_CERTS naming a copy of <dir>/ca.pem:
# Docker's DNS answers api.github.com on <network> with the stand-in, and the client trusts this
# certificate on top of its own store, so nothing outside the case trusts it.
#
# It answers POST /app/installations/<digits>/access_tokens as GitHub does for an App's JWT: 201,
# with a token ghs_stubImage<n>, numbered from 1, that expires an hour later. It checks no JWT. Every
# other request fails closed with 500 and a body naming the stand-in. It prints one line per
# request, "<method> <path> <status>", to the container's log.
#
# Not checked against GitHub, since no test reaches the internet. Checked on 2026-12-16 against
# https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app (201,
# with token and expires_at).
# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/wait-for.sh"

start_stub_github_token_api() {
  local dir="$1" network="$2" container="$3" image="$4"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
    -subj /CN=api.github.com -addext subjectAltName=DNS:api.github.com \
    -keyout "$dir/key.pem" -out "$dir/ca.pem" 2> /dev/null
  chmod 0644 "$dir/key.pem"
  cat > "$dir/server.ts" << 'TS'
let minted = 0;

Bun.serve({
  port: 443,
  tls: { cert: Bun.file('/stub/ca.pem'), key: Bun.file('/stub/key.pem') },
  fetch: (request) => {
    const path = new URL(request.url).pathname;
    const answer = (status: number, body: unknown): Response => {
      console.log(`${request.method} ${path} ${status}`);
      return Response.json(body, { status });
    };

    if (request.method === 'POST' && /^\/app\/installations\/\d+\/access_tokens$/u.test(path)) {
      minted += 1;

      return answer(201, {
        token: `ghs_stubImage${minted}`,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      });
    }

    return answer(500, { message: 'stub-github-token-api answers no other request' });
  },
});

console.log('listening');
TS
  docker network inspect "$network" > /dev/null 2>&1 || docker network create "$network" > /dev/null
  docker run -d --name "$container" --network "$network" --network-alias api.github.com \
    --user 0 --read-only -v "$dir:/stub:ro" --entrypoint bun "$image" /stub/server.ts > /dev/null
  wait_for 30 "$container to listen" sh -c "docker logs '$container' 2>&1 | grep -qx listening"
}
