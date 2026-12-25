import type { Output } from '@pulumi/pulumi';
import type { z } from 'zod';
import type { ATCGatewayServiceClient } from '../shared/atc-gateway-service-clients.ts';
import type { atcGatewayConfigSchema } from './atc-gateway-config-schema.ts';

// .env's values, resolved by `op run`
export type Environment = Readonly<Record<string, string | undefined>>;

// Pulumi Config's methods take a type argument that they never check, so these take none
export interface StackConfig {
  readonly get: (key: string) => string | undefined;
  readonly getBoolean: (key: string) => boolean | undefined;
  readonly getObject: (key: string) => unknown;
  readonly getSecret: (key: string) => Output<string> | undefined;
}

export type ATCGatewayRawConfig = z.input<typeof atcGatewayConfigSchema>;

export type ATCGatewayConfig = z.output<typeof atcGatewayConfigSchema>;

export type ATCGatewayDaemon = ATCGatewayConfig['daemons'][string];

export type ATCDaemonEndpoint = { readonly name: string } & Pick<
  ATCGatewayDaemon,
  'address' | 'alertSeverity'
>;

export interface ATCGatewayBackupSecrets {
  readonly repository: Output<string>;
  readonly password: Output<string>;
  readonly accessKeyID: Output<string>;
  readonly secretAccessKey: Output<string>;
}

// the GitHub login and classic read:packages token k3s pulls the private GHCR images with
export interface GHCRPullCredential {
  readonly username: string;
  readonly token: Output<string>;
}

export interface BackupImage {
  readonly reference: string;
  readonly pullCredential: GHCRPullCredential;
}

export interface ATCGatewayInputs {
  readonly config: ATCGatewayConfig;
  readonly secrets: {
    readonly pullCredential: GHCRPullCredential;

    // the bearer token the gateway presents to each daemon, by daemon name
    readonly tokens: Readonly<Record<string, Output<string>>>;

    // restic to R2; without it there is no backup CronJob
    readonly backup?: ATCGatewayBackupSecrets;

    // the one address the Access policy in front of the gateway's sign-in pages lets in
    readonly ownerEmail: Output<string>;

    // the fixed bearer token of each service client of /mcp, by client name. Present only while
    // the gateway image knows --service-token-file (atc 7.14.0 and later)
    readonly serviceTokens?: Readonly<Partial<Record<ATCGatewayServiceClient, Output<string>>>>;
  };
}

interface NixieConfig {
  // the nixie and nixie-web images of one release, each by tag and digest
  readonly image: string;
  readonly webImage: string;

  // the one public DNS name, which points at the host's tailnet address
  readonly hostname: string;
}

// a nightly job that ships the backup sets nixie stages: nixie.db to the data repo and keys.db to
// the key repo, both restic repos in nixie's own R2 bucket
export interface NixieBackupInputs {
  // the nixie-backup image of nixie's release, by tag and digest
  readonly image: string;
  readonly pullCredential: GHCRPullCredential;
  readonly secrets: {
    readonly dataRepository: Output<string>;
    readonly dataPassword: Output<string>;
    readonly keyRepository: Output<string>;
    readonly keyPassword: Output<string>;
    readonly accessKeyID: Output<string>;
    readonly secretAccessKey: Output<string>;
  };
}

export interface NixieInputs {
  readonly config: NixieConfig;
  readonly secrets: {
    // the host's age identity, which decrypts deploy/nixie/secrets.sops.yaml
    readonly ageHostKey: Output<string>;

    // git-sync's read-only deploy key for zgeoff/nixie-definitions
    readonly definitionsDeployKey: Output<string>;

    // Pulumi's own Cloudflare token, for the certificate's DNS-01 challenge
    readonly dnsToken: Output<string>;
  };

  // without it there is no backup CronJob
  readonly backup?: NixieBackupInputs;
}

interface FilesConfig {
  // by tag and digest
  readonly image: string;

  // the one public DNS name, which the tunnel serves
  readonly hostname: string;
}

// a nightly restic backup of the files service's volume to its own repository in R2
export interface FilesBackupInputs {
  readonly image: string;
  readonly secrets: {
    readonly repository: Output<string>;
    readonly password: Output<string>;
    readonly accessKeyID: Output<string>;
    readonly secretAccessKey: Output<string>;
  };
}

export interface FilesInputs {
  readonly config: FilesConfig;

  readonly pullCredential: GHCRPullCredential;

  // the SHA-256 of each role token, as hex, the agent hashes split by commas; the cluster never
  // holds a token
  readonly tokenHashes: {
    readonly agent: Output<string>;
    readonly owner: Output<string>;
  };

  // without it there is no backup CronJob
  readonly backup?: FilesBackupInputs;
}

// what the boxxy server takes from the stack config
interface BoxxyConfig {
  // by tag and digest
  readonly image: string;

  // the server's name on the tailnet, served by nixie's Traefik on the host's tailnet address
  readonly tailnetHostname: string;

  // the repos, as owner/name, that the merge job may write to and the agent may run in
  readonly repos: readonly string[];

  // Set to serve the server's MCP tools on a public door, through the shared tunnel. While it is
  // unset, the server has no public route.
  readonly publicDoor?: {
    // the public DNS name of the door's /mcp and OAuth paths
    readonly hostname: string;
  };

  // the caller that hq's imp door names each listed imp, by the issuer that signs its identity
  // tokens and its id; never owner, which only the owner token and a passkey sign-in act as
  readonly impCallers: readonly BoxxyImpCaller[];
}

interface BoxxyImpCaller {
  readonly issuer: string;
  readonly id: string;
  readonly caller: string;
}

// a nightly restic backup of the boxxy store to its own repository in R2, run by the atc gateway's
// backup image
export interface BoxxyBackupInputs {
  readonly image: string;
  readonly secrets: {
    readonly repository: Output<string>;
    readonly password: Output<string>;
    readonly accessKeyID: Output<string>;
    readonly secretAccessKey: Output<string>;
  };
}

export interface BoxxyInputs {
  readonly config: BoxxyConfig;
  readonly pullCredential: GHCRPullCredential;
  readonly secrets: {
    // each caller's bearer token: the owner, his lead agent, and hq's deploy job
    readonly callerTokens: {
      readonly owner: Output<string>;
      readonly leadAgent: Output<string>;
      readonly deploy: Output<string>;
    };

    // the Claude setup token the agent's sessions run on
    readonly claudeToken: Output<string>;

    // the zgeoff-boxxy App's ID and key, which the merge job mints its installation token from
    readonly githubApp: { readonly appID: Output<string>; readonly privateKey: Output<string> };

    // the zgeoff-agents App, whose read-only installation tokens the server mints for the
    // changed-paths function and the atc plug-in's default-branch reads
    readonly readApp: {
      readonly clientID: Output<string>;
      readonly installationID: Output<string>;
      readonly privateKey: Output<string>;
    };

    // the token of the boxxy service client at the atc gateway
    readonly atcToken: Output<string>;
    readonly pepysToken: Output<string>;

    // the noslop App's keys, which noslop posts each review with
    readonly noslopApp: {
      readonly appID: Output<string>;
      readonly privateKey: Output<string>;
      readonly installationID: Output<string>;
    };
  };

  // without it there is no backup CronJob
  readonly backup?: BoxxyBackupInputs;
}

// what stickybeak takes from the stack config
interface StickybeakConfig {
  // the stickybeak and stickybeak-machine images of one release, each by tag and digest; impd pulls
  // the machine image, which each preview boots from
  readonly image: string;
  readonly machineImage: string;

  // the name of the API and the preview links on the tailnet, served by nixie's Traefik on the
  // host's tailnet address
  readonly hostname: string;

  // the repos that get previews
  readonly repos: readonly StickybeakRepo[];
}

export interface StickybeakRepo {
  // as owner/name
  readonly name: string;

  // the secrets its previews get, by their names in the server's config
  readonly secrets?: readonly string[] | undefined;
}

export interface StickybeakInputs {
  readonly config: StickybeakConfig;
  readonly secrets: {
    // the SHA-256 of each API token, as hex; the server's config holds no token
    readonly tokenHashes: { readonly owner: Output<string>; readonly agents: Output<string> };

    // the zgeoff-stickybeak App, which reads the repos and writes the preview comments
    readonly githubApp: {
      readonly clientID: Output<string>;
      readonly privateKey: Output<string>;
      readonly webhookSecret: Output<string>;
    };

    // impd's token for the previews project, made by hand: Pulumi's Token can't name a project
    readonly impdToken: Output<string>;
  };
}

export interface AlertWebhook {
  readonly url: string;

  // the Discord user a critical alert mentions, so the message pushes a notification
  readonly mentionUserID: string;
}

interface PepysConfig {
  // the cloud-pepys image, by tag and digest: ingest, the host and the API run its binaries
  readonly image: string;

  // the public DNS name of ingest's public routes, which the shared tunnel serves
  readonly webhookHostname: string;

  // the public DNS name of the API's /mcp and OAuth paths, which the shared tunnel serves; while it
  // is unset, the API serves /rpc alone and nothing of it is public
  readonly apiHostname?: string;

  // the DNS name of every API path, /rpc included, which nixie's Traefik serves on the host's
  // tailnet address; while it is unset, the API has no tailnet route
  readonly tailnetHostname?: string;

  // the audience that a telemetry sender's identity token must name; while it is unset, ingest
  // refuses every telemetry export
  readonly impIdentityAudience?: string;

  // the telemetry forwarders' sender route, which nixie's Traefik serves on the host's tailnet
  // address; while it is unset, the route has no name and ingest trusts no forwarder
  readonly forwarder?: PepysForwarderConfig;

  // the sha256 digest of each service client's secret, by client name; each client signs in at
  // the API's /mcp with the read scope. A digest is no secret, so the stack config holds it.
  readonly serviceClientDigests?: Readonly<Record<string, string>>;
}

interface PepysForwarderConfig {
  // the DNS name whose one path, /forwarded/v1/logs, reaches ingest
  readonly hostname: string;

  // the audience that a forwarder's identity token must name; never the imps' audience
  readonly audience: string;
}

// a nightly rclone copy of the Garage buckets to an R2 bucket
export interface PepysBackupInputs {
  readonly secrets: {
    readonly garageAccessKeyID: Output<string>;
    readonly garageSecretAccessKey: Output<string>;
    readonly r2Endpoint: Output<string>;
    readonly r2AccessKeyID: Output<string>;
    readonly r2SecretAccessKey: Output<string>;
  };
}

export interface PepysInputs {
  readonly config: PepysConfig;

  readonly pullCredential: GHCRPullCredential;

  readonly secrets: {
    readonly garageRPCSecret: Output<string>;
    readonly garageAdminToken: Output<string>;

    // s2-lite's key on the facts bucket, which Garage imports at its start
    readonly s2GarageAccessKeyID: Output<string>;
    readonly s2GarageSecretAccessKey: Output<string>;
    readonly s2AccessToken: Output<string>;

    // each secret that a route of the deployment checks, by the variable ingest reads
    readonly ingest: Readonly<Record<string, Output<string>>>;
  };

  // without it there is no backup CronJob
  readonly backup?: PepysBackupInputs;
}

// the secrets in impd that the Pulumi program owns, by their name in impd
export type ImpdSecretName =
  | 'boxxy-imp-door'
  | 'pepys-telemetry'
  | 'op-connect'
  | 'preview-model-counted'
  | 'nixie-preview-model'
  | 'github-imp-agents'
  | 'linear-imp-agents'
  | 'gh-read'
  | 'gh-build';

export interface ImpdInputs {
  // a host-wide manage token for impd's API, which the provider refuses for any narrower token
  readonly token: Output<string>;

  readonly secretValues: Readonly<Record<ImpdSecretName, Output<string>>>;

  // the zgeoff-agents GitHub App's IDs, which the github-app secrets bind to; plain, so a preview
  // shows each binding. impd finds the App's installation on each grant's owner.
  readonly githubApp: GithubAppIDs;
}

export interface GithubAppIDs {
  readonly clientID: string;
}
