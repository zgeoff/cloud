import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createBackgroundWork } from '@zgeoff/std';
import { createCloneMirror } from './create-clone-mirror.ts';
import { createKeyedLock } from './create-keyed-lock.ts';
import { createMetrics } from './create-metrics.ts';
import { createMirrorState } from './create-mirror-state.ts';
import { formatCause } from './format-cause.ts';
import { loadGitMirrorConfig } from './load-git-mirror-config.ts';
import { makeGitRunner } from './make-git-runner.ts';
import { runStartup } from './run-startup.ts';
import { runUpkeep } from './run-upkeep.ts';
import { serveCloneMirror } from './serve-clone-mirror.ts';

const UPKEEP_INTERVAL_MS = 30 * 60 * 1000;
const config = loadGitMirrorConfig(process.env);

await mkdir(config.stateDirectory, { recursive: true });
await mkdir(config.directory, { recursive: true, mode: 0o755 });

// git's home: empty on each start, under the state directory, the one place besides the mirrors
// that the service may write
const homeDirectory = join(config.stateDirectory, 'git-home');

await rm(homeDirectory, { recursive: true, force: true });
await mkdir(homeDirectory, { recursive: true });

const context = {
  config,
  runGit: makeGitRunner({
    gitBinary: config.gitBinary,
    pathValue: config.pathValue,
    homeDirectory,
  }),
  lock: createKeyedLock(),
  state: await createMirrorState(config.stateDirectory),
  metrics: createMetrics(config.metricsFile),
  sizes: new Map<string, number>(),
  upkeeps: new Set<string>(),
  now: Date.now,
  log: (line: string) => {
    console.log(line);
  },
};

await runStartup(context);

const server = await serveCloneMirror(config.socketPath, createCloneMirror(context));

const background = createBackgroundWork({
  onError: (error, label) => {
    context.log(`git-mirror: ${label} failed: ${formatCause(error)}`);
  },
});

const upkeepTimer = setInterval(() => {
  background.run('the upkeep of the mirrors', () => runUpkeep(context));
}, UPKEEP_INTERVAL_MS);

// before the listening line, so a SIGTERM that follows it always stops the service cleanly
const terminated = Promise.withResolvers<undefined>();

process.once('SIGTERM', () => {
  terminated.resolve(undefined);
});

console.log(`git-mirror listening on ${config.socketPath}`);

await terminated.promise;

clearInterval(upkeepTimer);

// a stop that fails prints its error and exits 1
await server.stop();

const stopped = await background.stop(5000);

if (stopped.unfinished.length > 0) {
  context.log(`git-mirror: stopped with work unfinished: ${stopped.unfinished.join(', ')}`);
}

process.exit(0);
