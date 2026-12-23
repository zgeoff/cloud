import { github } from './network.ts';

interface ReplacedAnswer {
  readonly method: 'GET' | 'POST' | 'PATCH';

  // the pathname, with no search
  readonly path: string;
  readonly build: () => Response;
}

// Answers the endpoint with the built response, but only a request that GitHub accepts: a request
// it refuses, such as one with a wrong token, still gets the refusal.
export function replaceGitHubAnswer(replaced: ReplacedAnswer): void {
  github.intercept(async (request, answer) => {
    const response = await answer();

    const isReplaced =
      response.ok &&
      request.method === replaced.method &&
      new URL(request.url).pathname === replaced.path;

    return isReplaced ? replaced.build() : response;
  });
}
