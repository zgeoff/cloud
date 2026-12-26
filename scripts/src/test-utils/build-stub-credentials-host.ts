import { readFileSync } from 'node:fs';
import { toShellArg } from '../../to-shell-arg.ts';
import type { StubAnswer, StubCall, StubHandler } from './build-stub-runner.ts';

interface StubHostFile {
  readonly content: string;
  readonly mode: string;
}

export interface StubCredentialsHostScenario {
  readonly host: string;
  readonly directory: string;
  readonly impdPort: string;

  readonly info: unknown;
  readonly secrets: Record<string, unknown>[];
  readonly tokens: Record<string, unknown>[];

  readonly files: Record<string, StubHostFile>;

  readonly unreachable?: boolean;

  readonly stoppedAt?: 'info' | 'secret-ls' | 'token-ls';
  readonly installError?: string;

  readonly secretAddError?: string;

  readonly writeError?: string;

  readonly alterBearer?: string;

  readonly tokenCheck?: StubAnswer;

  readonly minted?: string;
  readonly mintError?: string;

  readonly goneBeforeStat?: readonly string[];

  // the stderr of a failed first mint after the App file step
  readonly appMintError?: string;
}

export interface StubCredentialsHost {
  readonly answer: StubHandler;

  readonly secretValues: Readonly<Record<string, string>>;

  readonly files: Readonly<Record<string, StubHostFile>>;
}

export function buildStubCredentialsHost(
  scenario: StubCredentialsHostScenario,
): StubCredentialsHost {
  const secretValues: Record<string, string> = {};

  return {
    answer: (call) =>
      call.argv[0] === 'ssh' ? answerSSHCall({ scenario, secretValues }, call) : undefined,
    secretValues,
    files: scenario.files,
  };
}

interface HostState {
  readonly scenario: StubCredentialsHostScenario;
  readonly secretValues: Record<string, string>;
}

function answerSSHCall(state: HostState, call: StubCall) {
  const [, batchOption, batch, timeoutOption, timeout, destination, line, ...rest] = call.argv;

  const isHostCall =
    batchOption === '-o' &&
    batch === 'BatchMode=yes' &&
    timeoutOption === '-o' &&
    timeout === 'ConnectTimeout=15' &&
    destination === `root@${state.scenario.host}` &&
    rest.length === 0;

  return isHostCall && line !== undefined ? answerHostCall(state, call, line) : undefined;
}

function answerHostCall(state: HostState, call: StubCall, line: string) {
  // OpenSSH's message for a refused connection, with the CR LF its log function ends a line with
  if (state.scenario.unreachable === true) {
    return {
      exitCode: 255,
      stderr: `ssh: connect to host ${state.scenario.host} port 22: Connection refused\r\n`,
    };
  }

  return answerPodmanCall(state, line, call.stdin) ?? answerShellCall(state, line, call.stdin);
}

const secretAdd = toLine([
  'podman',
  'exec',
  '-i',
  'imp-host',
  'impz',
  'secrets',
  'add',
  'glm',
  '--kind',
  'custom',
  '--hosts',
  'api.z.ai',
  '--header',
  'authorization',
  '--scheme',
  'bearer',
]);

function answerPodmanCall(state: HostState, line: string, stdin: string) {
  if (line === secretAdd) {
    return createSecret(state, stdin);
  }

  const reads = {
    [toLine(['podman', 'exec', 'imp-host', 'impz', 'info'])]: ['info', state.scenario.info],
    [toLine(['podman', 'exec', 'imp-host', 'impz', 'secrets', 'list'])]: [
      'secret-ls',
      state.scenario.secrets,
    ],
    [toLine(['podman', 'exec', 'imp-host', 'impz', 'tokens', 'list'])]: [
      'token-ls',
      state.scenario.tokens,
    ],
  } as const;

  const read = Object.entries(reads).find(([command]) => command === line)?.[1];

  return read === undefined ? undefined : buildReadAnswer(state, read);
}

function toLine(words: readonly string[]): string {
  return words.map((word) => toShellArg(word)).join(' ');
}

function createSecret(state: HostState, stdin: string) {
  if (state.scenario.secretAddError !== undefined) {
    // impz 9.0.0 exits 2 for a usage error (apps/cli/src/cli/print-failure.ts)
    return { exitCode: 2, stderr: `${state.scenario.secretAddError}\n` };
  }

  // imp 1.0.0 reads only the value's line
  state.secretValues['glm'] = stdin.split('\n')[0] ?? '';

  const secret = {
    name: 'glm',
    kind: 'static',
    rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
    env: [],
    imps: [],
    createdAt: '2026-10-07T12:00:00.000Z',
  };

  state.scenario.secrets.push(secret);

  // imp 1.0.0 prints the added secret with droppedGrants (SecretAddedSchema)
  return { stdout: `${JSON.stringify({ ...secret, droppedGrants: 0 })}\n` };
}

// imp's module runs imp-host with --rm, so a stopped imp-host leaves no container; podman's
// message and exit code for an exec in a missing container, checked against podman 5
const stoppedError = 'Error: no container with name or ID "imp-host" found: no such container\n';

function buildReadAnswer(state: HostState, [step, value]: readonly [string, unknown]): StubAnswer {
  return state.scenario.stoppedAt === step
    ? { exitCode: 125, stderr: stoppedError }
    : { stdout: `${JSON.stringify(value)}\n` };
}

const hostScripts = {
  // a host script is known by its text on stdin; real bash runs each in its own test
  write: readFileSync(new URL('../../host/write-atc-gateway-token.sh', import.meta.url), 'utf8'),
  check: readFileSync(new URL('../../host/check-atc-imp-token.sh', import.meta.url), 'utf8'),
  mint: readFileSync(new URL('../../host/mint-atc-imp-token.sh', import.meta.url), 'utf8'),
  app: readFileSync(new URL('../../host/install-atc-github-app.sh', import.meta.url), 'utf8'),
};

function answerShellCall(state: HostState, line: string, stdin: string): StubAnswer | undefined {
  const directory = state.scenario.directory;
  const gatewayToken = `${directory}/gateway-token`;
  const impToken = `${directory}/imp-token`;

  const install =
    'mountpoint -q "$1" || { echo "$1 is not a mount point; nothing written" >&2; exit 1; }; install -d -m 0700 -o root -g root "$1"';

  const answers: Record<string, () => StubAnswer | undefined> = {
    [toLine(['true'])]: () => ({}),
    [toLine(['bash', '-c', install, 'bash', directory])]: () => buildInstallAnswer(state),
    [toLine(['ls', directory])]: () => buildListAnswer(state),
    [toLine(['sha256sum', gatewayToken])]: () => buildSumAnswer(state),
    [toLine(['bash', '-s', '--', directory])]: () =>
      stdin.startsWith(hostScripts.write) ? runHostScript(state, stdin) : undefined,
    [toLine(['bash', '-s', '--', directory, '/run/atc-github-token'])]: () =>
      stdin.startsWith(hostScripts.app)
        ? installGitHubApp(state, stdin.slice(hostScripts.app.length))
        : undefined,
    [toLine(['bash', '-s', '--', directory, 'podman', 'exec', 'imp-host', 'impz'])]: () =>
      stdin === hostScripts.mint ? runHostScript(state, stdin) : undefined,
    [toLine([
      'bash',
      '-s',
      '--',
      directory,
      state.scenario.impdPort,
      'podman',
      'exec',
      '-e',
      'IMP_TOKEN',
      '-e',
      'IMP_URL',
      'imp-host',
      'impz',
    ])]: () => (stdin === hostScripts.check ? checkTokenFile(state) : undefined),
    [toLine(['stat', '-c', '%n %U %a %s bytes', directory, gatewayToken, impToken])]: () =>
      buildStatAnswer(state),
  };

  return answers[line]?.();
}

function buildInstallAnswer(state: HostState) {
  const error = state.scenario.installError;

  return error === undefined ? {} : { exitCode: 1, stderr: `${error}\n` };
}

function buildListAnswer(state: HostState) {
  const names = Object.keys(state.scenario.files).toSorted();

  return { stdout: names.map((name) => `${name}\n`).join('') };
}

function buildSumAnswer(state: HostState) {
  const path = `${state.scenario.directory}/gateway-token`;
  const file = state.scenario.files['gateway-token'];

  if (file === undefined) {
    return { exitCode: 1, stderr: `sha256sum: ${path}: No such file or directory\n` };
  }

  const hasher = new Bun.CryptoHasher('sha256');

  const sum = hasher.update(file.content + (state.scenario.alterBearer ?? '')).digest('hex');

  return { stdout: `${sum}  ${path}\n` };
}

function runHostScript(state: HostState, stdin: string): StubAnswer | undefined {
  if (stdin.startsWith(hostScripts.write)) {
    return writeGatewayToken(state, stdin.slice(hostScripts.write.length));
  }

  return stdin === hostScripts.mint ? createImpToken(state) : undefined;
}

function writeGatewayToken(state: HostState, rest: string) {
  if (state.scenario.writeError !== undefined) {
    return { exitCode: 1, stderr: `${state.scenario.writeError}\n` };
  }

  state.scenario.files['gateway-token'] = {
    // the script's `read` takes the line after it, and writes it back with a newline
    content: `${rest.split('\n')[0] ?? ''}\n`,
    mode: '400',
  };

  return {};
}

const mintGrantable = [
  // the host mint script's --grantable list, in its order
  'glm',
  'claude-setup-token',
  'github-imp-agents',
  'linear-imp-agents',
  'op-connect',
  'pepys-telemetry',
  'gh-read',
  'gh-build',
  'codex-chatgpt',
  'files-upload',
  'stickybeak',
];

function createImpToken(state: HostState) {
  if (state.scenario.mintError !== undefined) {
    return { exitCode: 1, stderr: `${state.scenario.mintError}\n` };
  }

  const missing = mintGrantable.find(
    (name) => !state.scenario.secrets.some((secret) => secret['name'] === name),
  );

  // impd's tokens.create fails with NOT_FOUND for a grantable name no secret has
  // (services/daemon/src/identity/auth/token-store.ts), and the mint runs with --human, so the CLI
  // prints it as a line of text, exit 1 (apps/cli/src/cli/print-failure.ts in zgeoff/impz)
  if (missing !== undefined) {
    return { exitCode: 1, stderr: `impz: NOT_FOUND: secret ${missing} not found\n` };
  }

  // impd keeps the order of the --grantable list (packages/daemon/src/identity/auth/token-store.ts)
  state.scenario.tokens.push({
    name: 'atc-cloud',
    scope: 'manage',
    imps: ['harness-*'],
    sshKeys: [],
    grantable: [...mintGrantable],
    createdAt: '2026-10-07T12:00:00.000Z',
  });

  const minted = state.scenario.minted ?? 'imp_fixture_minted_token\n';
  const notice = 'impz: token atc-cloud made; impd shows its secret only this once\n';

  // the host script saves only a mint of exactly one line
  if (minted.split('\n').length !== 2) {
    return { exitCode: 1, stderr: notice };
  }

  state.scenario.files['imp-token'] = { content: minted, mode: '400' };

  // impz 9.0.0's `tokens create --human` prints the new secret alone on stdout, after its notice on
  // stderr (apps/cli/src/commands/tokens-command.ts)
  return { stderr: notice };
}

// what install-atc-github-app.sh prints and saves; real bash runs it in its own test
function installGitHubApp(state: HostState, rest: string): StubAnswer {
  const path = `${state.scenario.directory}/github-app.json`;
  const line = rest.split('\n')[0] ?? '';
  const exists = state.scenario.files['github-app.json'] !== undefined;

  if (!exists && line === '') {
    return { exitCode: 1, stderr: `no App file came on stdin, and ${path} is missing\n` };
  }

  if (!exists) {
    state.scenario.files['github-app.json'] = { content: `${line}\n`, mode: '400' };
  }

  const saved = exists ? `skip: ${path} exists\n` : `wrote ${path}\n`;

  if (state.scenario.appMintError !== undefined) {
    return { exitCode: 1, stdout: saved, stderr: `${state.scenario.appMintError}\n` };
  }

  return { stdout: `${saved}ok: atc-github-token published a new token\n` };
}

// what impz prints for `tokens whoami` with the token the mint script makes: the identity impd
// answers, with the grant its scope and imps make
// (services/daemon/src/surface/create-token-routes.ts in zgeoff/impz)
const mintedIdentity = {
  kind: 'token',
  name: 'atc-cloud',
  scope: 'manage',
  imps: ['harness-*'],
  grantable: mintGrantable,
  imageRefPrefix: null,
  grants: [{ scope: 'manage', on: { names: ['harness-*'] } }],
};

function checkTokenFile(state: HostState): StubAnswer {
  if (state.scenario.files['imp-token'] === undefined) {
    return { exitCode: 120 };
  }

  return state.scenario.tokenCheck ?? { stdout: `${JSON.stringify(mintedIdentity)}\n` };
}

function buildStatAnswer(state: HostState): StubAnswer {
  const gone = new Set(state.scenario.goneBeforeStat);

  const found = ['gateway-token', 'imp-token'].map((name) => {
    const file = gone.has(name) ? undefined : state.scenario.files[name];
    const path = `${state.scenario.directory}/${name}`;

    return file === undefined
      ? { error: `stat: cannot statx '${path}': No such file or directory\n` }
      : { line: `${path} root ${file.mode} ${Buffer.byteLength(file.content)} bytes\n` };
  });

  const lines = found.map((entry) => entry.line ?? '').join('');
  const errors = found.map((entry) => entry.error ?? '').join('');

  return {
    exitCode: errors === '' ? 0 : 1,
    stdout: `${state.scenario.directory} root 700 4096 bytes\n${lines}`,
    stderr: errors,
  };
}
