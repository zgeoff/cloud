// The environment the worker plug-ins run git in: the server's own, plus a credential helper that
// hands git the read token in `tokenFile` for github.com. The helper reads the file at each call,
// so git always gets the token the keeper saved last, and finds the file through a variable, so no
// path needs quoting into the shell. Git ignores the helper's output for `store` and `erase`, and
// the helper prints nothing for them.
export function buildGitEnv(
  env: Readonly<Record<string, string | undefined>>,
  tokenFile: string,
): Readonly<Record<string, string | undefined>> {
  return {
    ...env,
    BOXXY_GIT_TOKEN_FILE: tokenFile,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'credential.https://github.com.helper',
    GIT_CONFIG_VALUE_0: `!f() { test "$1" = get || exit 0; echo username=x-access-token; printf 'password=%s\\n' "$(cat "$BOXXY_GIT_TOKEN_FILE")"; }; f`,
    GIT_TERMINAL_PROMPT: '0',
  };
}
