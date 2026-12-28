// Installs, and rotates, the credentials file that drift-check.service reads at each run
// (nixos/modules/drift-check.nix): one KEY=VALUE line per variable of run-host-drift-check.ts.
// Values reach the host on ssh's stdin only. Run `bun scripts/install-drift-check-credentials.ts`.

import { geoffcloudSSHDestination } from './geoffcloud-ssh-destination.ts';
import type { AttachedRunner } from './run-attached-process.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import { toBashQuotedArg } from './to-bash-quoted-arg.ts';

export interface InstallDriftCheckCredentialsOptions {
  // the DRIFT_CHECK_* variables
  readonly env: Readonly<Record<string, string | undefined>>;

  // runs op and ssh, which may ask the person to approve the call on stderr
  readonly runAttached: AttachedRunner;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// each variable the check reads, and the item and field that hold it, in DRIFT_CHECK_VAULT, which
// no GitHub workflow reads; a deploy: prefix names an item in DRIFT_CHECK_DEPLOY_VAULT
const fields = [
  ['PULUMI_BACKEND_URL', 'r2-pulumi-state-read/backend-url'],
  ['AWS_ACCESS_KEY_ID', 'r2-pulumi-state-read/access-key-id'],
  ['AWS_SECRET_ACCESS_KEY', 'r2-pulumi-state-read/secret-access-key'],
  ['PULUMI_CONFIG_PASSPHRASE', 'deploy:pulumi-passphrase/credential'],
  ['CLOUDFLARE_API_TOKEN', 'cloudflare-read/credential'],
  ['TAILSCALE_OAUTH_CLIENT_ID', 'tailscale-read/client-id'],
  ['TAILSCALE_OAUTH_CLIENT_SECRET', 'tailscale-read/client-secret'],
  ['TAILSCALE_TAILNET', 'tailscale-read/tailnet'],

  // read by no unit of this system, which records its outcomes as textfile metrics, but by the drift
  // check and switch alert of an older generation, which a rollback can return to and which refuse
  // a file without it
  ['ALERT_WEBHOOK_URL', 'deploy:alert-webhook/credential'],
] as const;

// runs on the host: writes stdin to $1 atomically, mode 0400 root, and refuses unless $2 is empty
// or a mount point, so the file never lands in the clear on the root disk
const remote = `set -euo pipefail
file=$1
if [ -n "$2" ] && ! mountpoint -q "$2"; then
  echo "$2 is not a mount point; nothing changed" >&2
  exit 1
fi
umask 077
mkdir -p "$(dirname "$file")"
tmp=$(mktemp "$file.XXXXXX")
trap "rm -f \\"$tmp\\"" EXIT
cat > "$tmp"
chmod 0400 "$tmp"
chown 0:0 "$tmp" 2>/dev/null || true
mv -f "$tmp" "$file"
trap - EXIT
echo "installed: $file ($(wc -l < "$file") lines, mode $(stat -c %a "$file"))"`;

export async function installDriftCheckCredentials(
  options: Readonly<InstallDriftCheckCredentialsOptions>,
): Promise<number> {
  const payload = await readPayload(options);

  if (typeof payload === 'number') {
    return payload;
  }

  // `local` runs the host side here, for the tests
  const host = readSetting(options, 'DRIFT_CHECK_HOST', geoffcloudSSHDestination);

  const file = readSetting(
    options,
    'DRIFT_CHECK_CREDENTIALS_FILE',
    '/var/lib/tank-cloud/host-secrets/drift-check/credentials',
  );

  // set and empty skips the host's check, so only an unset variable takes the default
  const mount = options.env['DRIFT_CHECK_SECRETS_MOUNT'] ?? '/var/lib/tank-cloud/host-secrets';
  const words = [remote, file, mount].map((word) => toBashQuotedArg(word));

  const argv =
    host === 'local'
      ? ['bash', '-c', remote, '_', file, mount]
      : ['ssh', '-o', 'BatchMode=yes', host, `bash -c ${words[0]} _ ${words[1]} ${words[2]}`];

  const installed = await options.runAttached(argv, { stdin: payload });

  options.printOut(installed.stdout.toString());
  options.printErr(installed.stderr.toString());

  return installed.exitCode;
}

// The file's lines, or the exit code that ends the run before the host is reached. The values stay
// bytes, so the host gets exactly what op printed.
async function readPayload(
  options: Readonly<InstallDriftCheckCredentialsOptions>,
): Promise<Buffer | number> {
  const vault = readSetting(options, 'DRIFT_CHECK_VAULT', 'cloud');
  const deployVault = readSetting(options, 'DRIFT_CHECK_DEPLOY_VAULT', 'cloud-deploy');
  const lines: Buffer[] = [];

  for (const [name, spec] of fields) {
    const ref = spec.startsWith('deploy:')
      ? `op://${deployVault}/${spec.slice('deploy:'.length)}`
      : `op://${vault}/${spec}`;

    const read = await options.runAttached(['op', 'read', '--no-newline', ref], {
      captureStdout: true,
    });

    options.printErr(read.stderr.toString());

    if (read.exitCode !== 0) {
      return read.exitCode;
    }

    if (read.stdout.length === 0 || read.stdout.includes('\n') || read.stdout.includes('\r')) {
      options.printErr(`the value at ${ref} is empty or holds a line break; nothing changed\n`);

      return 1;
    }

    lines.push(Buffer.from(`${name}=`), read.stdout, Buffer.from('\n'));
  }

  return Buffer.concat(lines);
}

// an empty variable takes the default, as an unset one does
function readSetting(
  options: Readonly<InstallDriftCheckCredentialsOptions>,
  name: string,
  fallback: string,
): string {
  const value = options.env[name] ?? '';

  return value === '' ? fallback : value;
}

if (import.meta.main) {
  process.exitCode = await installDriftCheckCredentials({
    env: process.env,
    runAttached: runAttachedProcess,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
