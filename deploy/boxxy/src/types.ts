import type { ImpAuthConfig } from '@zgeoff/boxxy-imp-auth/server';

// The server install's configuration, read once at start-up, each secret as its plain value.
export interface InstallConfig {
  // the volume that holds the store, the JSONL files and noslop's home folder
  readonly dataFolder: string;

  // 0 takes a free port
  readonly port: number;

  // the repos, as owner/name, that the merge job may write to
  readonly repos: readonly string[];

  // the server's own PATH, which noslop gets too
  readonly path: string;

  // each caller's name, as hq's flows know the owner and his lead agent, and its token
  readonly callerTokens: Readonly<Record<'owner' | 'lead-agent' | 'deploy', string>>;

  // the zgeoff-boxxy App, which merges
  readonly githubApp: { readonly id: number; readonly privateKey: string };

  // the App whose installation tokens, read-only, the changed-paths function and the atc plug-in's
  // default-branch reads send
  readonly readApp: {
    readonly clientID: string;
    readonly installationID: string;
    readonly privateKey: string;
  };

  // pepys: the ingest address that the facts sink posts to, the private API's address that the
  // workflow feed reads, and the sink's token; each address is 'disabled' when the stack has no
  // pepys, and the install then leaves out the plug-in that needs it
  readonly pepys: { readonly url: string; readonly apiURL: string; readonly token: string };

  readonly alertFeed?: {
    readonly grafana: { readonly url: string; readonly token: string };
    readonly boxxyToken: string;
  };

  // the atc plug-in's reach: the gateway's base URL, the boxxy service client's token, and the
  // folder on the atc daemon's host that holds the skills source at each pinned commit
  readonly atc: {
    readonly url: string;
    readonly token: string;
    readonly skillsRoot: string;
  };

  // the public door that serves the MCP tools: the https origin clients reach it at, and the port
  // it listens on; undefined leaves the door off
  readonly door: { readonly publicURL: string; readonly port: number } | undefined;

  // hq's imp door: the host name the imps call the server at, which impd's broker sets as each
  // identity token's audience; impd's trust documents; and the caller each listed imp gets
  readonly impDoor: ImpAuthConfig;

  // impd's API, where each review imp is made: its https origin, and a token that manages the
  // `reviews` project only
  readonly impd: { readonly url: string; readonly token: string };

  // the noslop App's keys, which noslop posts its review with
  readonly noslopApp: {
    readonly id: string;
    readonly privateKey: string;
    readonly installationID: string;
  };
}
