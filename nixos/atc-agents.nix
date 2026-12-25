# What a Claude session gets from the atc daemon of any cloud host: its Linear MCP server, its
# settings and the auth profiles whose impd secrets every host's impd holds. A profile names a
# secret, never its value.
{
  claudeAuth = {
    mcpServers.linear = {
      url = "https://mcp.linear.app/mcp";
      profile = "linear";
    };
  };

  # Every Claude entry turns the built-in Artifact tool off, which saves about 14k tokens of
  # context per session. They go on the entry because the daemon host has no ~/.claude to
  # copy, and atc's copy of one drops these keys. An entry's settings and env reach the
  # session's generated --settings file whatever the host holds.
  #
  # The empty attribution keeps Claude Code's "Generated with" line, co-author trailer and
  # session link out of each commit and pull request, which the default adds.
  claudeSettings = {
    enableArtifact = false;
    # no one answers a question in an agent session, so the tool would only stall it
    permissions.deny = [
      "Artifact"
      "AskUserQuestion"
    ];
    attribution = {
      commit = "";
      pr = "";
      sessionUrl = false;
    };
  };
  noArtifactEnv.CLAUDE_CODE_DISABLE_ARTIFACT = "1";

  authProfiles = {
    claude = {
      secret = "claude-setup-token";
      host = "api.anthropic.com";
      header = "authorization";
      scheme = "bearer";
    };
    github = {
      secret = "github-imp-agents";
      kind = "github";
    };
    linear = {
      secret = "linear-imp-agents";
      host = "mcp.linear.app";
      header = "authorization";
      scheme = "bearer";
    };
    # The ChatGPT subscription sign-in that impd renews. A Codex session signs in with it, and so does
    # the Codex CLI in a Claude session, so a review by Codex needs no key in the imp
    # (atc docs/guides/configuration/codex-subscription.md). Each host's impd holds a sign-in of its
    # own, because ChatGPT replaces the refresh token at each renewal, which breaks any copy of it.
    codex = {
      secret = "codex-chatgpt";
      kind = "oauth";
      host = "chatgpt.com";
      header = "authorization";
      scheme = "bearer";
    };
  };
}
