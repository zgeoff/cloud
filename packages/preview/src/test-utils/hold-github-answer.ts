import { github } from './network.ts';

export interface HeldGitHubAnswer {
  // resolves once GitHub has the request
  readonly reached: Promise<void>;
  readonly release: () => void;
}

// Holds GitHub's answer to one endpoint, given as the method, a space, and the path with its
// search, until release. Every other request gets its answer at once.
export function holdGitHubAnswer(endpoint: string): HeldGitHubAnswer {
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();

  github.intercept(async (request, answer) => {
    const response = await answer();

    const url = new URL(request.url);

    if (`${request.method} ${url.pathname}${url.search}` === endpoint) {
      reached.resolve();

      await released.promise;
    }

    return response;
  });

  return { reached: reached.promise, release: released.resolve };
}
