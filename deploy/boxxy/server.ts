import { startSpawn } from '@boxxy/spawn-subprocess';
import { systemClock } from '@zgeoff/std';
import { buildEvaluatorCommandPrefix } from './src/build-evaluator-command-prefix.ts';
import { startInstall } from './src/start-install.ts';

// The cloud-boxxy image's entry: the owner's server install of @boxxy/server, run by Bun from
// this folder and its node_modules. It reads its configuration and secrets from the environment,
// and exits 1 with a message that names each missing variable, or why the read App minted no token,
// never a value.
const started = await startInstall(process.env, {
  fetch,
  installFolder: import.meta.dir,
  evaluatorCommandPrefix: buildEvaluatorCommandPrefix(import.meta.dir),
  clock: systemClock,
  spawn: startSpawn,
  writeLog: (entry) => {
    console.error(JSON.stringify(entry));
  },
});

if (started.kind === 'refused') {
  console.error(started.message);
  process.exit(1);
}

const server = started.server;

console.log(JSON.stringify({ level: 'info', message: 'boxxy server listening', url: server.url }));

// a failed replay leaves the server serving with no live version until hq's next put
if (started.replay.kind === 'failed') {
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'boxxy server kept no live version',
      reason: started.replay.message,
    }),
  );
}

// Kubernetes stops the pod with SIGTERM: the server stops claiming, waits for the work in flight
// and stops its evaluators before the process exits
const terminated = Promise.withResolvers<undefined>();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    terminated.resolve(undefined);
  });
}

await terminated.promise;

// a stop that fails prints its error and exits 1
await server.stop();

process.exit(0);
