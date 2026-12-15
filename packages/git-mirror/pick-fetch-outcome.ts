import { pickFailureKind } from './pick-failure-kind.ts';
import type { GitResult } from './types.ts';

interface FetchEvidence {
  readonly fetched: GitResult;
  readonly sizeBytes: number;
  readonly mirrorLimitBytes: number;
}

// The size comes first: a fetch that wrote objects and then failed can still have taken the mirror
// past its limit.
export function pickFetchOutcome(evidence: FetchEvidence): 'oversize' | 'gone' | 'failed' | 'ok' {
  if (evidence.sizeBytes > evidence.mirrorLimitBytes) {
    return 'oversize';
  }

  if (evidence.fetched.exitCode === 0) {
    return 'ok';
  }

  return !evidence.fetched.timedOut && pickFailureKind(evidence.fetched.stderr) === 'gone'
    ? 'gone'
    : 'failed';
}
