// GitHub's installation token endpoint, run by an image's bun, so it imports nothing. Not checked
// against GitHub; checked on 2026-12-16 against https://docs.github.com/en/rest/apps/apps
// (create an installation access token: 201 with token and expires_at).
let minted = 0;

Bun.serve({
  port: 443,
  tls: { cert: Bun.file('/stub/ca.pem'), key: Bun.file('/stub/key.pem') },
  fetch: (request) => {
    const path = new URL(request.url).pathname;

    const answer = (status: number, body: unknown): Response => {
      process.stdout.write(`${request.method} ${path} ${status}\n`);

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

process.stdout.write('listening\n');
