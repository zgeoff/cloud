# Red main

When a repo's Main workflow fails, nothing starts work on it, and main can stay broken for a day or
more. A small service in the cluster, the red-main listener, follows pepys's change feed and files
an urgent bug in boxxy for each broken main. boxxy's bug flow then builds, reviews and merges the
fix. The owner steps in only when boxxy holds the bug or asks for a go-ahead.

## Shape

```mermaid
flowchart LR
  main[Main run in a repo] -->|webhook| pepys
  pepys -->|change feed| listener[red-main listener]
  listener -->|"item.file, urgent bug"| boxxy
  boxxy --> agent[build agent]
  agent -->|pull request| review[noslop review]
  review -->|boxxy merges| main
```

## Contracts

The listener reads the `github_workflow_status` feed of pepys. Two pepys designs own that contract:
[the change feed](https://github.com/zgeoff/pepys/blob/main/docs/design/pepys/change-feed.md) and
[GitHub workflow status](https://github.com/zgeoff/pepys/blob/main/docs/design/github-workflow-status.md).
`deploy/pepys` names the feed:

```ts
export const deployment = defineDeployment({
  // …existing fields
  feeds: ['github_workflow_status'],
});
```

The listener files one bug through boxxy's published contract:

```ts
await boxxy.item.file({
  type: 'bug',
  key: 'red-main/wren/kite/50103693619/1', // red-main/<owner>/<name>/<run ID>/<run attempt>
  title: 'Main is failing in wren/kite',
  body, // the text below, at the top level: boxxy refuses a body inside fields from 0.10.2
  fields: {
    repo: 'wren/kite',
    urgent: true,
    acceptance: [
      'The cause of each failed job is fixed or reverted, and the pull request shows the proof or says why only main can show it.',
    ],
  },
});
// → { item: 'red-main/wren/kite/50103693619/1', filed: true }
//   filed is false when the key was filed before
```

```text
Main failed on push: https://github.com/wren/kite/actions/runs/50103693619
Commits since it last passed: https://github.com/wren/kite/compare/f8d0957...a4c8d84

Get main passing again. Read the failed jobs' logs first. Then fix the cause or revert the commit
that broke it, whichever gets main passing sooner.

- When the job failed by chance, fix what makes it unreliable. A rerun alone doesn't finish this bug.
- Run the failed jobs' commands yourself before you finish, where your machine can run them.
- When an open pull request already fixes this, or main passes again and you find nothing to fix,
  end with `blocked` and say so.
```

The decision is a pure function over what the listener has read:

```ts
// red-main listener module
function pickMove(input: {
  // the repo's Main rows: one for push runs, one for scheduled runs
  rows: readonly WorkflowStatus[];
  liveBug: RedMainBug | null;

  // when this process saw the repo's last red-main bug end
  lastEndSeenAt: string | null;
}): Move;

// a row of the feed, with the columns that the pepys design lists
type WorkflowStatus = { state: 'passing' | 'failing'; run_started_at: string /* … */ };

interface RedMainBug {
  key: string;

  // item.why shows the verdict `hold`, or a message that the bug waits for
  isStuck: boolean;
}

type Move =
  | { kind: 'file'; row: WorkflowStatus }
  | { kind: 'close'; key: string } // reason: "Main passes again."
  | { kind: 'none' };
```

boxxy's install gets a fourth caller:

```ts
// boxxy install module
callerTokens: Readonly<Record<'owner' | 'lead-agent' | 'deploy' | 'red-main', string>>;
```

## Constraints

When to file and close:

- The listener acts on the workflow `.github/workflows/main.yml` of each repo in `boxxy.repos`, and
  on nothing else.
- The listener decides for a repo when one of its rows changes, and for every repo once a minute.
  Each time, it first reads the live red-main bugs from boxxy.
- A repo has at most one live red-main bug.
- When a row is failing and the repo has no live red-main bug, the listener files one. When both
  rows are failing, it files for the run that finished last.
- A run that started more than 3 minutes before `lastEndSeenAt` files nothing, because it started
  before the last bug's fix merged. The run that tests the fix starts as boxxy merges it, up to a
  minute or so before the listener sees the bug end, so that run still counts.
- When boxxy answers `filed: false`, the listener files nothing more for that run and attempt.
- When every row of a repo is passing, the listener closes the repo's red-main bug if it is stuck.
  It leaves a bug that an agent is working on.

Running:

- The listener stores nothing on disk. When it starts, and each time its connection or its stream
  ends, it drops its rows and reads the feed from the start.
- The listener acts only once it has read up to the feed's newest entry, so it never files for a
  failure that a later entry ends.
- When boxxy refuses a call or doesn't answer, the listener tries again at the next minute, with the
  move that the rows ask for then.
- The listener runs as one replica, and a new one starts only after the old one stops.
- The listener fails its readiness probe when it has had no bytes from pepys, keep-alives included,
  or no answer from boxxy, for 10 minutes. The cluster's alert for a pod that isn't ready then
  reaches the owner in Discord.

Access:

- The `red-main` caller may call `item.list`. It may call `item.why` and `item.close` for a key that
  starts with `red-main/`. It may call `item.file` for a `bug` with such a key, and only with the
  fields shown in Contracts, because a bug's `waitsFor` field can file other work. The server
  refuses every other call from it.
- The network policies admit the listener to the pepys API and to the boxxy server. The listener has
  no public or tailnet route, and reaches nothing else but DNS.
- The listener's container holds one secret, its boxxy token.

## Decisions

- **boxxy owns a broken main until it passes.** boxxy merges the fix itself in the repos that its
  merge job may write to, so the owner isn't a step.
- **An agent may fix, revert or repair a flaky test.** The agent has the log, so it chooses better
  than a fixed rule.
- **No check holds back a fix that weakens a test.** The owner audits the work afterwards and
  corrects what they find.
- **The listener follows pepys's change feed.** pepys receives GitHub's events already, so no repo
  needs a workflow and nothing polls GitHub.

## Designer's calls and assumptions

- **The listener is a service of its own, in this repo.** Inside pepys, it would tie pepys to one
  use of its data. Inside the boxxy server, it would need a new kind of plug-in.
- **The listener holds no GitHub credential.** The bug links the run, and the agent reads which jobs
  failed. Naming the jobs in the title would need a token that reads Actions.
- **The listener keeps the end of a bug in memory.** boxxy's contract gives no end time. Adding one
  takes a change to boxxy's store and a release, and saves one spare session after a restart.
- **The listener asks boxxy for its live bugs every minute.** A bug can end or get stuck while no
  run finishes, and no feed tells the listener.
- **Assumes hq's `bug` type takes the body from the top level.** Its input schema asks for
  `fields.body` today, which boxxy refuses from 0.10.2. Before building the listener, the builder
  files a `bug` with a top-level body against the live server's version, on a draft. When hq refuses
  it, the builder changes hq's input schema first.

## Accepted risks

- **A bug is filed twice for one break.** It happens when the listener restarts between a fix and
  the run that tests it, or when a run without the fix starts in the last 3 minutes. It reaches
  boxxy as one spare agent session, which finds nothing to fix and ends `blocked`. The listener
  closes that bug once main passes.
- **A fix that only main can test may be wrong.** Main stays broken, and the listener files a bug
  for the new run. The owner sees each try as a red-main bug in boxxy. Nothing limits the number of
  tries.
- **A break that only the owner can fix waits for them, and hides a later break in the same repo.**
  An expired deploy key is one example. The bug stays held in boxxy, where the owner sees it with
  every other held item.
- **Closing a stuck bug can leave its pull request open.** The owner sees it in the repo's list, and
  can merge or close it.
- **A repo whose `main.yml` is deleted while it fails keeps a failing row.** It costs one bug. The
  owner sees it held in boxxy.
- **Three agent sessions run at once, so an urgent bug can wait for one to end.** The owner sees the
  queue in boxxy and can raise the limit.
- **Code that takes over the listener can read pepys's `/rpc` queries and the titles of boxxy's
  items.** The listener takes input only from pepys and boxxy, and the network policies keep it from
  sending that data out of the cluster.

## Builder decides

- The listener's folder, image and internal names.
- The HTTP clients for the feed and for boxxy.
- The resource limits of the pod.

## Out of scope

- A workflow other than Main, such as a release check or a repo sync.
- A repo outside `boxxy.repos`. Adding one there is the owner's call.
- Stopping merges while main is broken.

## Open questions

- **For the owner: which Actions access do build agents get?** With `actions: write` on the
  `gh-build` role, an agent can run a main-only job on its branch. It can also start or cancel any
  workflow of its repo. These workflows hand a secret to branch code, so they need closing first:
  repo-sync, cloud's release check, and vers's end-to-end tests. Until the owner decides, the role
  gets `actions: read`, so an agent can read a failed job's log.
