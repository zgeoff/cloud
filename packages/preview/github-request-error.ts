export class GitHubRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);

    this.name = 'GitHubRequestError';
    this.status = status;
  }
}
