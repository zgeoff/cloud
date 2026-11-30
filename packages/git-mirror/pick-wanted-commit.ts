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
    }
  | {
      readonly ok: false;
      readonly code: 'invalid_commit' | 'missing_ref';
      readonly reason: string;
    };

// The ID it names is a candidate: the mirror may lack it, or it may name a tag, a tree or a blob,
// so the caller resolves it to a commit in the mirror.
export function pickWantedCommit(
  request: WantedCommitRequest,
  refs: ReadonlyMap<string, string>,
): WantedCommit {
  if (COMMIT_ID_PATTERN.test(request.ref)) {
    return { ok: true, sha: request.ref, branch: null };
  }

  const match = findRemoteRef(refs, request.ref);

  if (request.sha !== undefined) {
    return COMMIT_ID_PATTERN.test(request.sha)
      ? { ok: true, sha: request.sha, branch: match?.branch ?? null }
      : { ok: false, code: 'invalid_commit', reason: 'the pinned commit is not a full commit ID' };
  }

  return match === null
    ? { ok: false, code: 'missing_ref', reason: 'the mirror has no branch or tag of that name' }
    : { ok: true, sha: match.sha, branch: match.branch };
}
