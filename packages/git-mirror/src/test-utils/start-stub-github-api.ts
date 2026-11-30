interface StubRepo {
  readonly id: number;
  readonly defaultBranch: string;
}

export interface StubGitHubAPI {
  readonly url: string;
  readonly setRepo: (fullName: string, repo: StubRepo) => void;
  readonly removeRepo: (fullName: string) => void;
  readonly stop: () => Promise<void>;
}

// GitHub's anonymous GET /repos/<owner>/<repo>, which answers 404 for a repo it was not given.
export function startStubGitHubAPI(): StubGitHubAPI {
  const repos = new Map<string, StubRepo>();

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    // oxlint-disable-next-line zgeoff/function-verb -- Bun.serve names its handler fetch
    fetch: (request) => {
      const fullName = new URL(request.url).pathname.replace(/^\/repos\//u, '').toLowerCase();

      const repo = repos.get(fullName);

      return repo === undefined
        ? Response.json({ message: 'Not Found' }, { status: 404 })
        : Response.json({ id: repo.id, default_branch: repo.defaultBranch });
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    setRepo: (fullName, repo) => {
      repos.set(fullName.toLowerCase(), repo);
    },
    removeRepo: (fullName) => {
      repos.delete(fullName.toLowerCase());
    },
    stop: () => server.stop(true),
  };
}
