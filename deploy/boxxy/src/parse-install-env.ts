import { impAuthConfigSchema } from '@zgeoff/boxxy-imp-auth/server';
import { isRecord } from '@zgeoff/std';
import type { InstallConfig } from './types.ts';

// Each variable the install reads, the secrets among them.
const variables = [
  'BOXXY_DATA',
  'BOXXY_PORT',
  'BOXXY_REPOS',
  'BOXXY_OWNER_TOKEN',
  'BOXXY_LEAD_AGENT_TOKEN',
  'BOXXY_DEPLOY_TOKEN',
  'BOXXY_GITHUB_APP_ID',
  'BOXXY_GITHUB_APP_PRIVATE_KEY',
  'BOXXY_READ_APP_CLIENT_ID',
  'BOXXY_READ_APP_INSTALLATION_ID',
  'BOXXY_READ_APP_PRIVATE_KEY',
  'BOXXY_ATC_URL',
  'BOXXY_ATC_TOKEN',
  'BOXXY_PEPYS_URL',
  'BOXXY_PEPYS_API_URL',
  'PEPYS_BOXXY_TOKEN',
  'BOXXY_ATC_SKILLS_ROOT',
  'NOSLOP_GITHUB_APP_ID',
  'NOSLOP_GITHUB_APP_PRIVATE_KEY',
  'NOSLOP_GITHUB_APP_INSTALLATION_ID',
  'BOXXY_IMPD_URL',
  'BOXXY_IMPD_TOKEN',
  'BOXXY_IMP_AUDIENCE',
  'BOXXY_IMP_ISSUERS',
  'BOXXY_IMP_CALLERS',
  'PATH',
] as const;

// The public door's variables, which are both set or both left out.
const doorVariables = ['BOXXY_DOOR_PUBLIC_URL', 'BOXXY_DOOR_PORT'] as const;

const alertFeedVariables = [
  'BOXXY_ALERT_FEED_GRAFANA_URL',
  'BOXXY_ALERT_FEED_GRAFANA_TOKEN',
  'BOXXY_ALERT_FEED_TOKEN',
] as const;

type Variable = (typeof variables)[number];

export type ParsedInstallEnv =
  | { readonly kind: 'ok'; readonly config: InstallConfig }
  | { readonly kind: 'refused'; readonly message: string };

const repoPattern = /^[\w.-]+\/[\w.-]+$/u;

// The install's configuration from the server's environment, or one message that names every
// missing or unreadable variable and never a value.
export function parseInstallEnv(
  env: Readonly<Record<string, string | undefined>>,
): ParsedInstallEnv {
  // the public door's two variables go together: both set turns it on, neither leaves it off, and
  // one alone is a missing variable
  const doorVariablesSet = doorVariables.filter((name) => (env[name] ?? '') !== '');

  const doorMissing =
    doorVariablesSet.length === 1 ? doorVariables.filter((name) => (env[name] ?? '') === '') : [];

  const alertFeedMissing = alertFeedVariables.filter((name) => (env[name] ?? '') === '');
  const alertFeedEnabled = alertFeedMissing.length !== alertFeedVariables.length;

  const missing = [
    ...variables.filter((name) => (env[name] ?? '') === ''),
    ...doorMissing,
    ...(alertFeedEnabled ? alertFeedMissing : []),
  ];

  if (missing.length > 0) {
    return {
      kind: 'refused',
      message: `the boxxy server can't start without these variables, which are missing or empty: ${missing.join(', ')}`,
    };
  }

  const valueOf = (
    name: Variable | (typeof doorVariables)[number] | (typeof alertFeedVariables)[number],
  ): string => env[name] ?? '';

  const port = Number(valueOf('BOXXY_PORT'));
  const githubAppID = Number(valueOf('BOXXY_GITHUB_APP_ID'));
  const repos = valueOf('BOXXY_REPOS').split(',');
  const doorPort = Number(valueOf('BOXXY_DOOR_PORT'));
  const doorEnabled = doorVariablesSet.length === doorVariables.length;
  const impIssuers = readTrustDocuments(valueOf('BOXXY_IMP_ISSUERS'));

  const impCallers = impAuthConfigSchema.shape.imps.safeParse(
    parseJSON(valueOf('BOXXY_IMP_CALLERS')),
  );

  const unreadable = [
    ...(Number.isInteger(port) && port >= 0 && port <= 65_535 ? [] : ['BOXXY_PORT']),
    ...(Number.isInteger(githubAppID) && githubAppID > 0 ? [] : ['BOXXY_GITHUB_APP_ID']),
    ...(repos.every((repo) => repoPattern.test(repo)) ? [] : ['BOXXY_REPOS']),
    ...(!doorEnabled || (Number.isInteger(doorPort) && doorPort >= 0 && doorPort <= 65_535)
      ? []
      : ['BOXXY_DOOR_PORT']),
    ...(!doorEnabled || isHTTPSOrigin(valueOf('BOXXY_DOOR_PUBLIC_URL'))
      ? []
      : ['BOXXY_DOOR_PUBLIC_URL']),
    ...(isHTTPSOrigin(valueOf('BOXXY_IMPD_URL')) ? [] : ['BOXXY_IMPD_URL']),
    ...(impIssuers === undefined ? ['BOXXY_IMP_ISSUERS'] : []),
    ...(impCallers.success ? [] : ['BOXXY_IMP_CALLERS']),
  ];

  // the two imp checks repeat the list's, so the type check knows both values were read
  if (unreadable.length > 0 || impIssuers === undefined || !impCallers.success) {
    return {
      kind: 'refused',
      message: `the boxxy server can't read these variables: ${unreadable.join(', ')}. Set BOXXY_PORT to a port, BOXXY_GITHUB_APP_ID to the App's number, and BOXXY_REPOS to owner/name pairs joined by commas. Set BOXXY_DOOR_PORT to a port and BOXXY_DOOR_PUBLIC_URL to the door's https origin, with no path. Set BOXXY_IMPD_URL to impd's https origin, with no path. Set BOXXY_IMP_ISSUERS to a JSON list of one or more impd trust documents, and BOXXY_IMP_CALLERS to a JSON list of { issuer, id, caller } entries whose caller is never owner`,
    };
  }

  const grafanaURL = valueOf('BOXXY_ALERT_FEED_GRAFANA_URL');

  if (alertFeedEnabled && (port === 0 || !isHTTPOrigin(grafanaURL))) {
    return {
      kind: 'refused',
      message:
        "the boxxy alert feed needs BOXXY_PORT set to a fixed port and BOXXY_ALERT_FEED_GRAFANA_URL set to Grafana's HTTP or HTTPS origin",
    };
  }

  return {
    kind: 'ok',
    config: {
      dataFolder: valueOf('BOXXY_DATA'),
      port,
      repos,
      path: valueOf('PATH'),
      callerTokens: {
        owner: valueOf('BOXXY_OWNER_TOKEN'),
        'lead-agent': valueOf('BOXXY_LEAD_AGENT_TOKEN'),
        deploy: valueOf('BOXXY_DEPLOY_TOKEN'),
      },
      githubApp: { id: githubAppID, privateKey: valueOf('BOXXY_GITHUB_APP_PRIVATE_KEY') },
      readApp: {
        clientID: valueOf('BOXXY_READ_APP_CLIENT_ID'),
        installationID: valueOf('BOXXY_READ_APP_INSTALLATION_ID'),
        privateKey: valueOf('BOXXY_READ_APP_PRIVATE_KEY'),
      },
      pepys: {
        url: valueOf('BOXXY_PEPYS_URL'),
        apiURL: valueOf('BOXXY_PEPYS_API_URL'),
        token: valueOf('PEPYS_BOXXY_TOKEN'),
      },
      ...(alertFeedEnabled
        ? {
            alertFeed: {
              grafana: {
                url: grafanaURL.replace(/\/$/u, ''),
                token: valueOf('BOXXY_ALERT_FEED_GRAFANA_TOKEN'),
              },
              boxxyToken: valueOf('BOXXY_ALERT_FEED_TOKEN'),
            },
          }
        : {}),
      atc: {
        url: valueOf('BOXXY_ATC_URL'),
        token: valueOf('BOXXY_ATC_TOKEN'),
        skillsRoot: valueOf('BOXXY_ATC_SKILLS_ROOT'),
      },
      door: doorEnabled
        ? { publicURL: valueOf('BOXXY_DOOR_PUBLIC_URL'), port: doorPort }
        : undefined,
      impDoor: {
        audience: valueOf('BOXXY_IMP_AUDIENCE'),
        issuers: impIssuers,
        imps: impCallers.data,
      },
      impd: { url: valueOf('BOXXY_IMPD_URL'), token: valueOf('BOXXY_IMPD_TOKEN') },
      noslopApp: {
        id: valueOf('NOSLOP_GITHUB_APP_ID'),
        privateKey: valueOf('NOSLOP_GITHUB_APP_PRIVATE_KEY'),
        installationID: valueOf('NOSLOP_GITHUB_APP_INSTALLATION_ID'),
      },
    },
  };
}

// impd's trust documents, as `impz identity jwks` prints each: a JSON list of one or more objects;
// the imp door checks each document's keys when it starts
function readTrustDocuments(value: string): Record<string, unknown>[] | undefined {
  const parsed = parseJSON(value);

  if (!Array.isArray(parsed) || parsed.length === 0) {
    return undefined;
  }

  const documents = parsed.filter((document) => isRecord(document));

  return documents.length === parsed.length ? documents : undefined;
}

// undefined for text that isn't JSON, which no JSON text parses to
function parseJSON(value: string): unknown {
  try {
    const parsed: unknown = JSON.parse(value);

    return parsed;
  } catch {
    return undefined;
  }
}

// An https origin alone, with no path, query, fragment or sign-in. The door's listener binds
// 0.0.0.0, where it refuses an http address, even a loopback one, and impd's token travels only
// over TLS.
function isHTTPSOrigin(value: string): boolean {
  if (!URL.canParse(value)) {
    return false;
  }

  const url = new URL(value);

  return url.protocol === 'https:' && (value === url.origin || value === `${url.origin}/`);
}

function isHTTPOrigin(value: string): boolean {
  if (!URL.canParse(value)) {
    return false;
  }

  const url = new URL(value);

  return (url.protocol === 'http:' || url.protocol === 'https:') && url.href === `${url.origin}/`;
}
