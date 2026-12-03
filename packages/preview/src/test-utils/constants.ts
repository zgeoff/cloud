export interface StoredComment {
  readonly id: number;

  readonly author: string;
  readonly repo: string;
  readonly number: number;
  body: string;
}

export const composeFiles = new Map<string, string>();
export const issueComments: StoredComment[] = [];

export interface StoredInstallationToken {
  readonly token: string;

  // the repositories the token reaches, as owner/name
  readonly repos: readonly string[];
  readonly expiresAt: Date;
}

// every installation token minted, in order
export const installationTokens: StoredInstallationToken[] = [];

// the stand-in App is installed on every repository but these
export const uninstalledRepos = new Set<string>();
