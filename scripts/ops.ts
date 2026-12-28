// The operator verbs: one stable name for each action that an agent session takes on cloud. Run one
// as `bun run ops:<verb> [-- <argument>…]`. --dry-run, as the first argument after the verb, prints
// the command and any check before it, and runs neither. See docs/runbooks/prod-apply.md.

import { join } from 'node:path';
import { match } from 'ts-pattern';
import { findJSONField } from './find-json-field.ts';
import { geoffcloudSSHDestination } from './geoffcloud-ssh-destination.ts';
import type { AttachedRunner } from './run-attached-process.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import type { Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';
import { toBashQuotedArg } from './to-bash-quoted-arg.ts';

export interface OpsOptions {
  readonly args: readonly string[];

  // the checkout that the verbs run in
  readonly repo: string;

  // GEOFFCLOUD_HOST, empty for the default
  readonly host: string;

  // runs the check's gh calls, whose output it reads
  readonly run: Runner;

  // runs the verb's command, which talks to the person
  readonly runAttached: AttachedRunner;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

const slug = 'zgeoff/cloud';

const verbs = [
  'switch-host',
  'switch-home',
  'main-run',
  'preview',
  'up',
  'switch-agent-image',
  'host',
  'cancel-prod-lock',
  'store-nixie-verify-kubeconfig',
];

export async function ops(options: Readonly<OpsOptions>): Promise<number> {
  const [verb = '', ...rest] = options.args;
  const dryRun = rest[0] === '--dry-run';
  const args = dryRun ? rest.slice(1) : rest;
  const command = pickCommand(verb, args, options);

  if ('usage' in command) {
    options.printErr(`usage: ${command.usage}\n`);

    return 2;
  }

  if (dryRun) {
    printDryRun(options, command);

    return 0;
  }

  if (command.guarded) {
    const refused = await runPushRunCheck(options);

    if (refused !== 0) {
      return refused;
    }
  }

  const result = await options.runAttached(command.argv, { cwd: command.directory });

  options.printOut(result.stdout.toString());
  options.printErr(result.stderr.toString());

  return result.exitCode;
}

interface Command {
  readonly argv: readonly string[];
  readonly directory: string;

  // whether the verb refuses while a Main or Host run of a push has not completed
  readonly guarded: boolean;
}

interface Usage {
  readonly usage: string;
}

function pickCommand(
  verb: string,
  args: readonly string[],
  options: Readonly<OpsOptions>,
): Command | Usage {
  const inRepo = (argv: readonly string[]) => ({ argv, directory: options.repo, guarded: false });
  const script = (name: string) => join(options.repo, 'scripts', name);

  return match<string, Command | Usage>(verb)
    .with('switch-host', () => inRepo(buildSwitchArgv('geoffcloud', options.repo, args)))
    .with('switch-home', () => inRepo(buildSwitchArgv('geoffcloud-home', options.repo, args)))
    .with('main-run', () => {
      const argv = pickMainRunArgv(args);

      return 'usage' in argv ? argv : inRepo(argv);
    })
    .with('preview', () => inRepo(['bun', 'run', 'preview', '--', ...args]))
    .with('up', () => ({ ...inRepo(['bun', 'run', 'up', '--', ...args]), guarded: true }))
    .with('switch-agent-image', () => inRepo(['bun', script('switch-agent-image.ts'), ...args]))
    .with('host', () => {
      const [remote = ''] = args;

      return args.length !== 1 || remote === ''
        ? { usage: "ops.ts host '<remote command>'" }
        : inRepo(['ssh', '-o', 'BatchMode=yes', options.host || geoffcloudSSHDestination, remote]);
    })
    .with('cancel-prod-lock', () => ({
      argv: [
        'op',
        'run',
        '--env-file=../.env',
        '--',
        'pulumi',
        'cancel',
        '--stack',
        'prod',
        ...args,
      ],
      directory: join(options.repo, 'infra'),
      guarded: true,
    }))
    .with('store-nixie-verify-kubeconfig', () =>
      args.length === 0
        ? inRepo(['bun', script('write-nixie-verify-kubeconfig.ts')])
        : { usage: 'ops.ts store-nixie-verify-kubeconfig' },
    )
    .otherwise(() => ({
      usage: `ops.ts <verb> [--dry-run] [<argument>…], where <verb> is one of: ${verbs.join(' ')}`,
    }));
}

// Each switch verb names its server, so a SWITCH_TARGET left in the caller's shell picks nothing.
function buildSwitchArgv(target: string, repo: string, args: readonly string[]): readonly string[] {
  return [
    'env',
    `SWITCH_TARGET=${target}`,
    'bash',
    join(repo, 'scripts/switch-geoffcloud.sh'),
    ...args,
  ];
}

function pickMainRunArgv(args: readonly string[]): readonly string[] | Usage {
  const usage = "ops.ts main-run [--tests '<job names>'] [<branch>]";
  const named = args[0] === '--tests';
  const tests = args[1] ?? '';

  if (named && tests === '') {
    return { usage };
  }

  const branches = named ? args.slice(2) : args;
  const [branch = 'main'] = branches;

  if (branches.length > 1 || branch === '') {
    return { usage };
  }

  const testsField = named ? ['-f', `tests=${tests}`] : [];

  return ['gh', 'workflow', 'run', 'main.yml', '-R', slug, '--ref', branch, ...testsField];
}

function printDryRun(options: Readonly<OpsOptions>, command: Readonly<Command>) {
  if (command.guarded) {
    options.printOut(`check: no Main or Host run of a push of ${slug} is queued or in progress\n`);
  }

  const words = command.argv.map((word) => ` ${toBashQuotedArg(word)}`).join('');

  options.printOut(`run in ${command.directory}:${words}\n`);
}

// Main's release job holds the prod stack, and Host's switch can restart the cluster under an apply.
// Each status is asked for on its own: a workflow keeps one waiting push run, so each list is short.
// A gh failure returns gh's exit code.
async function runPushRunCheck(options: Readonly<OpsOptions>): Promise<number> {
  const active: string[] = [];

  // the order a run moves in, so one that moves on between two queries is still seen by a later one
  const statuses = ['requested', 'pending', 'waiting', 'queued', 'in_progress'];

  const queries = ['main.yml', 'host.yml'].flatMap((workflow) =>
    statuses.map((status) => ({ workflow, status })),
  );

  for (const query of queries) {
    const listed = await options.run([
      'gh',
      'run',
      'list',
      '-R',
      slug,
      '--workflow',
      query.workflow,
      '--event',
      'push',
      '--status',
      query.status,
      '-L',
      '100',
      '--json',
      'status,url',
    ]);

    options.printErr(listed.stderr.toString());

    if (listed.exitCode !== 0) {
      return listed.exitCode;
    }

    const runs: unknown = JSON.parse(listed.stdout.toString());

    if (!Array.isArray(runs)) {
      throw new TypeError(`ops: gh listed no array of runs for the status ${query.status}`);
    }

    active.push(
      ...runs.map(
        (run: unknown) =>
          `  ${String(findJSONField(run, 'status'))} ${String(findJSONField(run, 'url'))}\n`,
      ),
    );
  }

  if (active.length === 0) {
    return 0;
  }

  options.printErr(
    `ops: a Main or Host run of a push has not completed; wait for it, then run the verb again:\n${active.join('')}`,
  );

  return 1;
}

if (import.meta.main) {
  process.exitCode = await ops({
    args: process.argv.slice(2),
    repo: join(import.meta.dir, '..'),
    host: process.env['GEOFFCLOUD_HOST'] ?? '',
    run: runProcess,
    runAttached: runAttachedProcess,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
