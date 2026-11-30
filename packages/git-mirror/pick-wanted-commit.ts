import { findRemoteRef } from './find-remote-ref.ts';

// the pattern of atc's COMMIT_ID_PATTERN
const COMMIT_ID_PATTERN = /^(?:[\da-f]{40}|[\da-f]{64})$/u;

interface WantedCommitRequest {
  readonly ref: string;
  readonly sha?: string | undefined;
}

type WantedCommit =
  | {
      readonly ok: true;
      readonly sha: string;
      readonly branch: string | null;
      readonly needsCheck: boolean;
    }
  | {
      readonly ok: false;
      readonly code: 'invalid_commit' | 'missing_ref';
      readonly reason: string;
    };

// needsCheck marks a commit that the request named, which the mirror may lack
export function pickWantedCommit(
  request: WantedCommitRequest,
  refs: ReadonlyMap<string, string>,
): WantedCommit {
  if (COMMIT_ID_PATTERN.test(request.ref)) {
    return { ok: true, sha: request.ref, branch: null, needsCheck: true };
  }

  const match = findRemoteRef(refs, request.ref);

  if (request.sha !== undefined) {
    return COMMIT_ID_PATTERN.test(request.sha)
      ? { ok: true, sha: request.sha, branch: match?.branch ?? null, needsCheck: true }
      : { ok: false, code: 'invalid_commit', reason: 'the pinned commit is not a full commit ID' };
  }

  return match === null
    ? { ok: false, code: 'missing_ref', reason: 'the mirror has no branch or tag of that name' }
    : { ok: true, sha: match.sha, branch: match.branch, needsCheck: false };
}
