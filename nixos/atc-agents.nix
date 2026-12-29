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
    # Reads of the imp vault through 1Password Connect. The broker adds the Connect token.
    op-connect = {
      secret = "op-connect";
      host = "op-connect.imp.internal";
      header = "authorization";
      scheme = "bearer";
      env = {
        OP_CONNECT_HOST = "https://op-connect.imp.internal";
        OP_CONNECT_TOKEN = "broker-placeholder";
      };
    };
    # Calls to the stickybeak API, which runs on geoffcloud-ovh. The broker adds the token that the
    # agents share.
    stickybeak = {
      secret = "stickybeak";
      host = "stickybeak.imp.internal";
      header = "authorization";
      scheme = "bearer";
      env = {
        STICKYBEAK_URL = "https://stickybeak.imp.internal";
        STICKYBEAK_TOKEN = "broker-placeholder";
      };
    };
    # The Grafana MCP server for boxxy's bug builds, which runs on geoffcloud-ovh and only reads. The
    # broker adds the token that the server asks each caller for, and the server alone holds
    # Grafana's own token.
    grafana = {
      secret = "grafana-mcp-agents";
      host = "grafana.imp.internal";
      header = "authorization";
      scheme = "bearer";
    };
    # The log records of a session's agents to pepys ingest. For the telemetry item, atc sets Claude
    # Code's four OpenTelemetry variables and writes the log exporter into each Codex config.toml of
    # the session, both with the profile's host: a made-up host that the broker serves pepys ingest
    # as. The stack config's pepys.impIdentityAudience names it, and the imp identity tokens name it
    # as their audience. The broker adds the bearer token and the imp identity token itself, so the
    # session holds neither and sends no placeholder.
    pepys-telemetry = {
      secret = "pepys-telemetry";
      host = "pepys.imp.internal";
      header = "authorization";
      scheme = "bearer";
      telemetry.logs = true;
    };
    # impd's gh-read GitHub App role, which reads every repo of the session repo's owner that the
    # app's installation covers: the boxxy-read agent selects it
    github-read = {
      secret = "gh-read";
      kind = "github-app";
      repos = "all";
    };
    # impd's gh-build GitHub App role, which atc scopes to the session's own repo, its default: the
    # boxxy-build agent selects it to push its branch and open the pull request
    github-build = {
      secret = "gh-build";
      kind = "github-app";
    };
  };

  # The agents that hq's recipes run on the boxxy server's atc plug-in: triage runs as boxxy-read and
  # every other agent recipe as boxxy-build. Each takes the host's Claude profiles with a GitHub App
  # role in place of github: boxxy-build pushes its branch and opens the pull request through
  # github-build, and boxxy-read reads through github-read. They set no skills, because boxxy names
  # its own at a pinned commit in each spawn.
  buildBoxxyAgents =
    {
      claudeAuth,
      claudeProfiles,
      claudeSettings,
      claudeEnv,
    }:
    let
      withGithubProfile = name: map (profile: if profile == "github" then name else profile);
    in
    {
      boxxy-build = {
        kind = "claude";
        auth = claudeAuth // {
          profiles = withGithubProfile "github-build" claudeProfiles;
        };
        settings = claudeSettings;
        env = claudeEnv // {
          GIT_AUTHOR_NAME = "zgeoff";
          GIT_AUTHOR_EMAIL = "3013783+zgeoff@users.noreply.github.com";
          GIT_COMMITTER_NAME = "zgeoff";
          GIT_COMMITTER_EMAIL = "3013783+zgeoff@users.noreply.github.com";
        };
      };
      boxxy-read = {
        kind = "claude";
        auth = claudeAuth // {
          profiles = withGithubProfile "github-read" (
            builtins.filter (profile: profile != "codex") claudeProfiles
          );
        };
        settings = claudeSettings;
        env = claudeEnv;
      };
    };

  # The agent of hq's bug build recipe: boxxy-build that also reads Grafana. It leaves out the imp
  # vault, because it reads log text that outsiders can write, and the broker already adds the
  # upload token that the vault holds.
  buildBoxxyBugAgent =
    boxxyBuild:
    boxxyBuild
    // {
      auth = boxxyBuild.auth // {
        mcpServers = boxxyBuild.auth.mcpServers // {
          grafana = {
            url = "https://grafana.imp.internal/mcp";
            profile = "grafana";
          };
        };
        profiles = builtins.filter (profile: profile != "op-connect") boxxyBuild.auth.profiles ++ [
          "grafana"
        ];
      };
    };
}
