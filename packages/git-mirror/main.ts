import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloneMirror } from './create-clone-mirror.ts';
import { createKeyedLock } from './create-keyed-lock.ts';
import { createMetrics } from './create-metrics.ts';
import { createMirrorState } from './create-mirror-state.ts';
import { loadGitMirrorConfig } from './load-git-mirror-config.ts';
import { makeGitRunner } from './make-git-runner.ts';
import { runStartup } from './run-startup.ts';
import { runUpkeep } from './run-upkeep.ts';
import { serveCloneMirror } from './serve-clone-mirror.ts';

const UPKEEP_INTERVAL_MS = 30 * 60 * 1000;
const config = loadGitMirrorConfig(process.env);

await mkdir(config.stateDirectory, { recursive: true });
await mkdir(config.directory, { recursive: true, mode: 0o755 });

const homeDirectory = await mkdtemp(join(tmpdir(), 'git-mirror-home-'));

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
  now: Date.now,
  log: (line: string) => {
    console.log(line);
  },
};

await runStartup(context);

const server = await serveCloneMirror(config.socketPath, createCloneMirror(context));

let upkeepRunning = false;

async function runOneUpkeep(): Promise<void> {
  if (upkeepRunning) {
    return;
  }

  upkeepRunning = true;

  try {
    await runUpkeep(context);
  } finally {
    upkeepRunning = false;
  }
}

const upkeepTimer = setInterval(() => {
  void runOneUpkeep();
}, UPKEEP_INTERVAL_MS);

// before the listening line, so a SIGTERM that follows it always stops the service cleanly
async function stopService(): Promise<void> {
  clearInterval(upkeepTimer);

  await server.stop();

  process.exit(0);
}

process.once('SIGTERM', () => {
  void stopService();
});

console.log(`git-mirror listening on ${config.socketPath}`);
