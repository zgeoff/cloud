import type { ExecHandle, Imp, ImpClient } from '@impz/client';
import { ExecError, ORPCError, createImpClient } from '@impz/client';
import { sendToEitherImpd } from './either-impd/send-to-either-impd.ts';
import type { ImpActivity } from './plan-slot-evictions.ts';

interface ImpCreateOptions {
  readonly name: string;
  readonly image: string;
  readonly memoryMib: number;
  readonly maxMemoryMib: number;
  readonly httpPort: number;
}

interface CommandResult {
  // null when a signal ended the command
  readonly code: number | null;

  // stdout and stderr, interleaved as they arrived
  readonly output: string;
}

interface CommandOptions {
  // impd refuses to start the command unless the broker's proxy and CA reach it, so a clone never
  // runs without the broker's GitHub credential
  readonly requireBroker?: boolean;
}

// impd confines each call to the imps its token names
export interface ImpdClient {
  readonly createImp: (options: ImpCreateOptions) => Promise<ImpActivity>;
  readonly readImp: (name: string) => Promise<ImpActivity | null>;
  readonly readImps: () => Promise<ImpActivity[]>;
  readonly sleepImp: (name: string) => Promise<void>;
  readonly wakeImp: (name: string) => Promise<void>;
  readonly updateHTTPPort: (name: string, httpPort: number) => Promise<void>;
  readonly updatePublicEgress: (name: string) => Promise<void>;
  readonly removeImp: (name: string) => Promise<void>;
  readonly installGrant: (name: string, secret: string) => Promise<void>;

  // grants the secret for the given paths only, and narrows a grant the imp already holds to them
  readonly installPathGrant: (
    name: string,
    secret: string,
    paths: readonly string[],
  ) => Promise<void>;
  readonly removeGrantsExcept: (name: string, kept: readonly string[]) => Promise<void>;
  readonly runCommand: (
    name: string,
    argv: readonly string[],
    options?: CommandOptions,
  ) => Promise<CommandResult>;
}

// impd's default policy, open, lets a guest reach imp-host's bridge, where the host's listeners
// take only the broker's calls; imp-host masquerades the guest, so no listener can tell the two
// apart. public refuses the guest every private range, and the broker dials from outside it.
const publicEgress = { mode: 'public', allow: [] } as const;

export function buildImpdClient(baseURL: string, token: string): ImpdClient {
  // imp's typed client, so a change to impd's contract fails the type check here
  const client = createImpClient({
    url: baseURL,
    token,
    fetch: sendToEitherImpd,
    connect: (url) => new WebSocket(url),
  });

  return {
    createImp: (options) =>
      withImpdErrors(async () => {
        const imp = await client.imps.create({ ...options, backup: false, policy: publicEgress });

        return toImpActivity(imp);
      }),
    readImp: (name) => readImpActivity(client, name),
    readImps: () =>
      withImpdErrors(async () => {
        const imps = await client.imps.list({});

        return imps.map((imp) => toImpActivity(imp));
      }),
    sleepImp: (name) =>
      withImpdErrors(async () => {
        await client.imps.sleep({ name });
      }),
    wakeImp: (name) =>
      withImpdErrors(async () => {
        await client.imps.wake({ name });
      }),
    updateHTTPPort: (name, httpPort) =>
      withImpdErrors(async () => {
        await client.imps.update({ name, httpPort });
      }),
    updatePublicEgress: (name) =>
      withImpdErrors(async () => {
        await client.imps.setPolicy({ name, policy: publicEgress });
      }),
    removeImp: (name) =>
      withImpdErrors(async () => {
        await client.imps.destroy({ name });
      }),
    installGrant: (name, secret) => withImpdErrors(() => installImpGrant(client, name, secret)),

    // impd replaces the filter of a grant that exists, so every boot sets the paths again
    installPathGrant: (name, secret, paths) =>
      withImpdErrors(async () => {
        await client.grants.add({ name, secret, filter: { paths: [...paths] } });
      }),
    removeGrantsExcept: (name, kept) =>
      withImpdErrors(() => removeImpGrantsExcept(client, name, kept)),
    runCommand: (name, argv, options = {}) =>
      withImpdErrors(async () => {
        const require = options.requireBroker === true ? { require: ['broker'] as const } : {};

        const handle = await client.openExec(name, argv, require);

        return readCommandResult(handle);
      }),
  };
}

class ImpdError extends Error {
  readonly code: string;

  constructor(code: string, message: string, cause: unknown) {
    // the code goes in the message, so a log line names it
    super(`impd ${code}: ${message}`, { cause });

    this.name = 'ImpdError';
    this.code = code;
  }
}

async function withImpdErrors<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof ORPCError || error instanceof ExecError) {
      throw new ImpdError(String(error.code), error.message, error);
    }

    throw error;
  }
}

function toImpActivity(imp: Imp): ImpActivity {
  // an impd before 6.4.0 returns no lastRequestAt, so a preview there keeps its old idle signal
  // rather than reading idle while in use; a boot's health probe sets it on a newer impd
  return { name: imp.name, state: imp.state, lastUsedAt: imp.lastRequestAt ?? imp.lastActiveAt };
}

async function readImpActivity(client: ImpClient, name: string): Promise<ImpActivity | null> {
  try {
    return await withImpdErrors(async () => {
      const imp = await client.imps.get({ name });

      return toImpActivity(imp);
    });
  } catch (error) {
    if (error instanceof ImpdError && error.code === 'NOT_FOUND') {
      return null;
    }

    throw error;
  }
}

async function installImpGrant(client: ImpClient, name: string, secret: string): Promise<void> {
  const granted = await readGrantedSecrets(client, name);

  if (granted.includes(secret)) {
    return;
  }

  await client.grants.add({ name, secret });
}

// the next impd's grants.list answers whole grants, which are what grants.details answers today
async function readGrantedSecrets(client: ImpClient, name: string): Promise<string[]> {
  const grants = await client.grants.details({ name });

  return grants.map((grant) => grant.secret);
}

async function removeImpGrantsExcept(
  client: ImpClient,
  name: string,
  kept: readonly string[],
): Promise<void> {
  const granted = await readGrantedSecrets(client, name);

  for (const secret of granted.filter((held) => !kept.includes(held))) {
    await client.grants.delete({ name, secret });
  }
}

async function readCommandResult(handle: ExecHandle): Promise<CommandResult> {
  const texts: string[] = [];

  const reads = Promise.all([
    readStreamTexts(handle.stdout, texts),
    readStreamTexts(handle.stderr, texts),
  ]);

  await handle.closeStdin();

  const [exit] = await Promise.all([handle.exit, reads]);

  return { code: exit.code, output: texts.join('') };
}

async function readStreamTexts(stream: ReadableStream<Uint8Array>, texts: string[]): Promise<void> {
  const decoder = new TextDecoder();

  for await (const chunk of stream) {
    texts.push(decoder.decode(chunk, { stream: true }));
  }

  texts.push(decoder.decode());
}
