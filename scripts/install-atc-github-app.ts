import type { ATCCredentialsPreflight } from './check-atc-credentials-preflight.ts';
import type { ATCCredentialsContext } from './load-atc-credentials-context.ts';
import { readHostScript } from './read-host-script.ts';
import { runOnHost } from './run-host-check.ts';
import { runOp } from './run-op.ts';

const appItem = 'zgeoff-agents-github-app';

// where the atc-github-token unit publishes the token (nixos/modules/atc-daemon.nix)
const tokenDirectory = '/run/atc-github-token';

export async function installATCGitHubApp(
  context: Readonly<ATCCredentialsContext>,
  preflight: Readonly<ATCCredentialsPreflight>,
): Promise<void> {
  const file = `${context.directory}/github-app.json`;

  context.printOut(
    `\n== 4/4 zgeoff-agents App: 1Password ${context.vault}/${appItem} to root@${context.host}:${file}, then a first read-only token\n`,
  );

  // the host script keeps an App file that exists, so the key is read only for a new one
  const appFile = preflight.hostFiles.includes('github-app.json') ? '' : await readAppFile(context);

  const script = await readHostScript('install-atc-github-app.sh');

  const stdin = Buffer.concat([script, Buffer.from(`${appFile}\n`)]);

  const printed = await runOnHost(
    context,
    ['bash', '-s', '--', context.directory, tokenDirectory],
    stdin,
  );

  context.printOut(printed);
}

const appFields = ['client_id', 'installation_id', 'private_key'] as const;

async function readAppFile(context: Readonly<ATCCredentialsContext>) {
  const app: Record<string, string> = {};

  for (const field of appFields) {
    app[field] = await runOp(context, [
      'read',
      '--no-newline',
      `op://${context.vault}/${appItem}/${field}`,
    ]);
  }

  // one line, since JSON escapes the key's newlines
  return JSON.stringify(app);
}
