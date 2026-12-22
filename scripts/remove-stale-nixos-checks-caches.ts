import type { Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';

export interface RemoveStaleNixosChecksCachesOptions {
  readonly run: Runner;

  // the command line's arguments: the key of the cache this run saved
  readonly args: readonly string[];
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

const listArgv = [
  'gh',
  'cache',
  'list',
  '--key',
  'nixos-checks-store-main-',
  '--ref',
  'refs/heads/main',
  '--limit',
  '100',
  '--json',
  'id,key',
  '--jq',
  String.raw`.[] | "\(.id) \(.key)"`,
];

// Removes every cache of the NixOS checks' store on main that an earlier run saved, so main holds
// the newest one. A cache left behind waits for GitHub's eviction of a cache unused for 7 days. The
// job installs no packages, so this file imports nothing outside Node, Bun and files that do the same.
export async function removeStaleNixosChecksCaches(
  options: Readonly<RemoveStaleNixosChecksCachesOptions>,
): Promise<number> {
  const [kept = ''] = options.args;

  if (options.args.length !== 1 || kept === '') {
    options.printErr('usage: remove-stale-nixos-checks-caches.ts <kept cache key>\n');

    return 2;
  }

  const listed = await options.run(listArgv);

  options.printErr(listed.stderr.toString());

  if (listed.exitCode !== 0) {
    return listed.exitCode;
  }

  for (const cache of collectStaleCaches(listed.stdout.toString(), kept)) {
    const removed = await options.run(['gh', 'cache', 'delete', cache.id]);

    options.printOut(removed.stdout.toString());
    options.printErr(removed.stderr.toString());

    if (removed.exitCode !== 0) {
      options.printErr(`remove-stale-nixos-checks-caches: left ${cache.key}\n`);
    }
  }

  return 0;
}

interface Cache {
  readonly id: string;
  readonly key: string;
}

// Runs on two commits of main overlap, so a cache of a later run than the kept one stays.
function collectStaleCaches(listing: string, kept: string): readonly Cache[] {
  const keptRun = findRunID(kept);

  return listing.split('\n').flatMap((line) => {
    const [id = '', key = ''] = line.split(' ');
    const run = findRunID(key);

    return keptRun !== null && run !== null && run < keptRun ? [{ id, key }] : [];
  });
}

// a cache key ends in the ID of the run that saved it
function findRunID(key: string): number | null {
  const run = key.slice(key.lastIndexOf('-') + 1);

  return /^[0-9]+$/u.test(run) ? Number(run) : null;
}

if (import.meta.main) {
  process.exitCode = await removeStaleNixosChecksCaches({
    run: runProcess,
    args: process.argv.slice(2),
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
