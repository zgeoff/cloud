interface GitEnvironmentInput {
  readonly pathValue: string;
  readonly homeDirectory: string;
}

export function buildGitEnvironment(input: GitEnvironmentInput): Record<string, string> {
  return {
    PATH: input.pathValue,
    HOME: input.homeDirectory,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  };
}
