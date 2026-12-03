export class GitHubRequestError extends Error {
  constructor(message: string) {
    super(message);

    this.name = 'GitHubRequestError';
  }
}
