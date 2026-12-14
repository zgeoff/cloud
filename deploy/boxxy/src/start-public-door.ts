import type { PublicDoor } from '@boxxy/auth-oauth';
import { createPublicDoor } from '@boxxy/auth-oauth';
import type { RunningServer } from '@boxxy/server';

export interface PublicDoorInputs {
  // the https origin clients reach the door at, which is the OAuth issuer
  readonly publicURL: string;

  // the file of the door's authorization database, on the volume
  readonly dbPath: string;
}

export interface OpenedPublicDoor {
  readonly door: PublicDoor;

  // Starts the listener once the server runs. It answers the door's address.
  readonly serve: (
    server: RunningServer,
    port: number,
  ) => { readonly url: string; readonly stop: () => Promise<void> };
}

// Opens the public door. Its `/mcp` route waits for the running server, which needs the door for
// its own middleware chain, so the two start in turn.
export async function openPublicDoor(inputs: PublicDoorInputs): Promise<OpenedPublicDoor> {
  const started = Promise.withResolvers<RunningServer>();
  let listener: Bun.Server<undefined> | undefined;

  const door = await createPublicDoor({
    publicURL: inputs.publicURL,
    hostname: '0.0.0.0',
    dbPath: inputs.dbPath,

    // the tunnel's connector reaches the door from a pod address that no one can name ahead, so
    // no peer vouches for the forwarded address
    trustForwardedFrom: [],
    writeSecurityLine: (line) => {
      console.log(line);
    },
    onSweepError: (error) => {
      console.error(
        JSON.stringify({
          level: 'error',
          message: 'the public door could not sweep its expired sign-ins',
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    },
    readPeer: (request) => listener?.requestIP(request)?.address ?? null,
    serveMCP: (request, auth) => started.promise.then((server) => server.serveMCP(request, auth)),
  });

  return {
    door,
    serve: (server, port) => {
      started.resolve(server);

      listener = Bun.serve({ hostname: '0.0.0.0', port, fetch: door.answerRequest });

      const serving = listener;

      return {
        url: `http://127.0.0.1:${serving.port}`,
        stop: async () => {
          await serving.stop();
          await door.stop();
        },
      };
    },
  };
}
