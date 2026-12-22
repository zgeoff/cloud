import type { StubAnswer, StubHandler } from './build-stub-runner.ts';

// Stands in for gh's update of a git ref. A test's answers follow gh_api's manual and
// docs.github.com/en/rest/git/refs#update-a-reference, read 2026-10-14, unchecked against a real gh:
// they settle neither a refused move's 422 message nor gh's stderr line.
export function buildStubRefGH(answer: Readonly<StubAnswer>): StubHandler {
  return (call) =>
    call.argv.slice(0, 4).join(' ') === 'gh api --method PATCH' ? answer : undefined;
}
