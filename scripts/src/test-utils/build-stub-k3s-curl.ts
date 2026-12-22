import type { StubHandler } from './build-stub-runner.ts';

// Stands in for curl against k3s's API, which answers only after the given number of tries. curl -s
// exits 28, with no output, when no answer comes within --max-time; curl.se/docs/manpage.html
export function buildStubK3sCurl(unansweredTries: number): StubHandler {
  let tries = 0;

  return (call) => {
    const isAPICall = call.argv[0] === 'curl' && call.argv.at(-1)?.endsWith('/livez') === true;

    if (isAPICall) {
      tries += 1;
    }

    const answer = tries > unansweredTries ? {} : { exitCode: 28 };

    return isAPICall ? answer : undefined;
  };
}
