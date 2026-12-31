import type { BumpPullRequest } from './decide.ts';

export interface TimedCheckRun {
  readonly run: BumpPullRequest['checkRuns'][number];
  readonly finishedAtMs: number;
}

// Every run that hasn't finished, and the last to finish of each check that has. GitHub lists each
// run that a commit ever had, so a failed run stays in the list after a later run of it passes.
export function pickLatestCheckRuns(timed: readonly TimedCheckRun[]): BumpPullRequest['checkRuns'] {
  return timed
    .filter(
      (each) =>
        each.run.status !== 'COMPLETED' ||
        !timed.some((other) => isSameCheck(other, each) && isLater(other, each)),
    )
    .map((each) => each.run);
}

function isSameCheck(one: TimedCheckRun, other: TimedCheckRun): boolean {
  return one.run.workflow === other.run.workflow && one.run.name === other.run.name;
}

// gh gives an unfinished run a finish time in the year 1, so only a finished run replaces another.
function isLater(one: TimedCheckRun, other: TimedCheckRun): boolean {
  return one.run.status === 'COMPLETED' && one.finishedAtMs > other.finishedAtMs;
}
