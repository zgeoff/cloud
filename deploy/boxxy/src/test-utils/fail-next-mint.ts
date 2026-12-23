import type { FakeGitHub } from '@zgeoff/testing/github';
import { HttpResponse } from 'msw';

// Answers 500 to the next mint of an installation token that GitHub accepts. A mint it refuses,
// such as one with a wrong JWT, still gets the refusal.
export function failNextMint(github: FakeGitHub): void {
  let isFailed = false;

  github.intercept(async (request, answer) => {
    const response = await answer();

    const isMint = response.status === 201 && request.url.endsWith('/access_tokens');

    if (isFailed || !isMint) {
      return response;
    }

    isFailed = true;

    return HttpResponse.json({ message: 'Server Error' }, { status: 500 });
  });
}
