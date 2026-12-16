export interface StoredInstallationToken {
  readonly token: string;
  readonly installationID: string;

  // the permissions the request asked for, as GitHub's request body names them
  readonly permissions: unknown;
  readonly expiresAt: string;
}

export interface StoredGithubRead {
  readonly path: string;
  readonly authorization: string | null;
}

// every installation token the stand-in minted, in order
export const installationTokens: StoredInstallationToken[] = [];

// every read of a repo or a pull request, in order
export const githubReads: StoredGithubRead[] = [];
