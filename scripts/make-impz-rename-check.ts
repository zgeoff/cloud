interface HelpResult {
  readonly exitCode: number;
  readonly timedOut?: boolean;
}

export type ImpzRenameCheck = (runHelp: () => Promise<HelpResult>) => Promise<boolean>;

// Tells whether impz has the commands of the release after 9.0.0-rc.7. Only that release has
// `create`, so runHelp runs `impz create --help`. The check keeps the first answer of impz itself.
export function makeImpzRenameCheck(): ImpzRenameCheck {
  let known: boolean | undefined;

  return async (runHelp) => {
    if (known !== undefined) {
      return known;
    }

    const help = await runHelp();

    // impz itself exits 0, 1 or 2 here. Any other status, such as one from a signal, ssh, podman or
    // a CLI that did not start, says nothing of the CLI, and a cleanup still calls it.
    if (help.timedOut !== true && help.exitCode <= 2) {
      known = help.exitCode === 0;
    }

    return help.exitCode === 0;
  };
}
