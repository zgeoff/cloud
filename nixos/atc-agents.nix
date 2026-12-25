# What a Claude session gets from the atc daemon of any cloud host: its Linear MCP server, its
# settings and the auth profiles whose impd secrets every host's impd holds. A profile names a
# secret, never its value.
let
  filesHostname =
    (builtins.head (builtins.filter (entry: entry.name == "files") (import ./exposure.nix).entries))
    .hostname;
in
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

  # The address that the pr-evidence skill and `bun verify publish` upload to, for an entry that
  # selects the files-upload profile. It sits here because atc takes only the profile's own host as a
  # profile URL.
  uploadEnv.CLOUD_FILES_URL = "https://${filesHostname}/api/files";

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
    # The upload token of the files service. impd's broker puts it on each request to the service, so
    # a session holds a placeholder and never the token, and needs no access to the vault that the
    # token is kept in.
    files-upload = {
      secret = "files-upload";
      host = filesHostname;
      header = "authorization";
      scheme = "bearer";
      env.CLOUD_FILES_TOKEN = "broker-placeholder";
    };
  };
}
