# Agent Guidelines

Infrastructure as code for `geoff.cloud`, the owner's general-purpose private cloud on the tailnet:
one Onidel VM running a single-node k3s cluster, with imp microVMs on the host as the first
workload. Read `docs/architecture/overview.md` for how the system fits together. Linear holds the
planned work.

## Vision

Aim every design, build and review decision at these goals:

- geoff.cloud runs your projects and the agents that build them, and running something new takes one
  PR.
- Every machine you own joins the same cloud: the VM today, the home host next, and whatever comes
  after.
- The cloud keeps itself current: it picks up each release of your projects and applies it without a
  step from you.
- The whole estate is code in this repo, so an agent can change anything you can, through the same
  PR.

## Required reading

Each skill below holds the rules for one kind of work, and this file doesn't repeat them. Load the
skill for the work before starting it. The rest of this file holds the rules that cover the whole
repo.

| Skill                | Load before                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------ |
| `code-style`         | writing, reviewing, or renaming any TypeScript: it holds the function-name verb table      |
| `project-code-style` | the same as `code-style`: cloud adds and replaces no code-style rule                       |
| `testing`            | designing, writing, or reviewing tests                                                     |
| `project-testing`    | the same as `testing`: cloud's lanes, harnesses and stand-ins, and the rules it replaces   |
| `ci-design`          | adding, changing, or reviewing a workflow or a job                                         |
| `project-ci-design`  | the same as `ci-design`: cloud's test budget and required check, and the rules it replaces |
| `docs-writing`       | writing or editing any committed prose: `docs/`, READMEs, this file, skills                |
| `skill-writing`      | writing or editing a skill                                                                 |
| `cold-read`          | checking a skill you wrote or changed, before its PR                                       |
| `deslop`             | editing the prose of a skill you wrote or changed, before its PR                           |

When you write or edit a skill:

1. Load the `skill-writing`, `cold-read` and `deslop` skills from your agent's own install. This
   repo keeps no copy of them.
2. Do every step in the "Check it" section of the `skill-writing` skill. In its last step, fill in
   the `## Checks` section of the PR template.

## Repo structure

cloud is one Bun workspace, plus a Go module and a Nix flake.

```text
infra/             the Pulumi program (TypeScript, Bun runtime)
provider/          the partial Onidel Pulumi provider, a Go module built with pulumi-go-provider's
                   infer package
sdk/onidel/        the provider's generated TypeScript SDK: never edit it by hand, regenerate it
                   with bun run sdk:gen
packages/topology/ the constants that the host, infra, the scripts and the images share, such as
                   ports, CIDRs, tailnet addresses and tags: change one here, never at a reader
packages/preview/  the preview service: one tailnet link per pull request, running in its own imp
packages/git-mirror/ the git mirror service: bare mirrors of the public repos a coding session
                   clones, and the oRPC endpoint that names each clone source
packages/files/    the file drop at files.geoff.cloud: token-gated uploads, public reads by an
                   unguessable ID, and expiry
workers/           Cloudflare Workers: the external health check
images/            container images: the agent image, the atc gateway and the files service
nixos/             the host flake
deploy/            the manifests and config of the workloads the cluster runs, such as nixie
scripts/           repo tooling, run through the root package.json scripts
  src/test-utils/  the test helpers; shell/ holds the shell suites' assertions and stand-ins
  e2e/             journeys that drive real containers from outside
docs/
  architecture/    what is built
  design/          designs not built yet
  runbooks/        operator and contributor procedures
  reference/       generated reference
```

## Packages

- Pin exact versions, with no `^` or `~` ranges. `bun add` saves exact versions. Check each version
  you write by hand.

## Import boundaries

- The `zgeoff/import-zones` lint rule enforces the import boundaries, and
  [`.oxlintrc.json`](.oxlintrc.json) holds its zones: no relative import into another workspace
  package, and the direction between infra's groups.
- Never add an `oxlint-disable-next-line zgeoff/import-zones` comment to make an import pass. Change
  the import, or change the zones in a PR that reviews the boundary.

## Commands

- Rerun the test files you're working on by naming them; the `project-testing` skill says how. The
  pre-push hook runs the related tests of the files you push, so don't run `bun run test:related` by
  hand first. Leave folders, lanes and whole suites to CI, because on a small host they are slow and
  can time out tests your change didn't break.
- `bun run format` fixes formatting.
- lefthook fixes the staged files before a commit. Before a push, it lints the files you changed,
  typechecks, runs their related tests and runs the docs checks. Fix what it reports. Run
  `bun run check:docs` when a skill you load says to. Leave the heavier checks to CI, because the
  host may have little memory.
- An agent session runs an operator action, such as a host switch, a workflow dispatch or an apply,
  through its `bun run ops:<verb>` script, never the script or workflow behind it. Find each verb,
  what it wraps and its preconditions in
  [the operator command reference](docs/runbooks/prod-apply.md#find-an-operator-command).
- Run `bun run lint` and `bun run typecheck` over the whole repo before a push. Both finish in
  seconds on a small host.
- Leave `bun run lint:full`, the type-aware lint, to CI. It adds the type-aware pass and the type
  check. oxlint runs both through `tsrs-lint` in tsgolint's place, because stock tsgolint runs out
  of memory under 2 GiB. The `tsrs` package ships `tsrs-lint`, and oxlint finds it on its own. The
  script builds the SDK first, so the type check reads its declarations and not its generated
  sources. Then it sets `TSRS_FAST=1`, tsrs's fast mode.

## Public repo and secrets

- This repo is public. Secrets live in the 1Password `cloud-deploy` vault, and a few other items
  stay in `cloud`. `.env` holds only `op://` references, resolved with
  `op run --env-file=.env -- <command>`.
- Never print a secret, and never log a whole Onidel VM object: the API returns the root password.
- Keep a new service in the cloud host-local or on the tailnet by default. To give it a public
  route, such as a tunnel hostname or a public DNS record, state the reason in its PR.

## Host safety

- Never write to `/dev/vdb` on the host directly. It holds the ZFS pool `tank`, which holds imp's
  data. ZFS commands on `tank`, such as `zpool trim tank`, are fine. The one exception is
  [Recover the data disk](docs/runbooks/restore-geoff-cloud.md#recover-the-data-disk), which
  recreates `tank` after the disk is lost.
- The host's firewall is NixOS's table `inet nixos-fw`, plus `inet cloud_host`, which admits each
  host port in `packages/topology/exposure.json`, such as the atc daemon's port and the bridge
  relays. imp's module adds `inet imp-forward`, and k3s and netavark (Podman) add their own tables.
  imp's `inet imp_egress` lives inside the imp-host container. Never `flush ruleset`, and keep
  `networking.nftables.flushRuleset` off.
- Tailscale SSH logs each session's full remote command line in `tailscaled.service`'s journal, and
  Alloy ships the host journal to Loki. So never put a secret in the command line of an SSH session
  to the host, including the `kubectl` arguments and inline scripts it runs. Send the secret on
  SSH's stdin, as `scripts/install-atc-gateway-credentials.ts` does, or read it from a root-only
  file on the host.
- impd owns the DNS records `dash.impz.geoff.cloud`, `*.impz.geoff.cloud` and
  `_acme-challenge.impz.geoff.cloud`. Never declare them in Pulumi. The bare `impz.geoff.cloud` is
  the tunnel's CNAME, and only Pulumi writes it: impd never writes a record for it.

## Host switches

- The `Main` run switches the host after each merge that changes a host input, as the next bullet
  says. Switch by hand only to clear a held switch, recover a failed one, or roll the host back.
  Switch by hand with `bun run ops:switch-host`, which runs `scripts/switch-geoffcloud.sh`, from a
  clean checkout of `main`. The one exception is the rollback in
  [the restore runbook](docs/runbooks/restore-geoff-cloud.md#3-roll-the-host-back-one-generation),
  which runs as root on the host. The script builds a `git archive` snapshot of the commit with
  `nix build --no-link` in a `nixos/nix` container. Only after the build exits 0 does it copy that
  exact store path to the host and activate it. `--build-only` stops after the build.
- The `switch-host` job of the `Main` workflow switches the host to the revision it applies, before
  the `release` job, when a commit after `deployed/host` touches a host input
  (`scripts/host-inputs.txt`). It runs `scripts/switch-geoffcloud.sh --unattended`, which holds the
  switch when the commits move the imp pin or the disk layout, or change how the host boots or who
  can reach it, because no agent can put those right. It also holds when the job cannot SSH to the
  host. A held switch exits 3 and leaves the profile untouched. When the commits cause the hold,
  every later run holds too, until the owner switches by hand. A hold on the host's state clears on
  the first run after the owner fixes that state. Every switch activates under a lock on the host,
  and refuses when the host records another commit than `deployed/host` held at the switch's start.
  Every switch moves the tag with a lease. When the tag names a commit that `main` does not hold, a
  switch by hand refuses before its build, because a newer `switch-host` run may have moved the tag.
  Pull `main` and switch again. See `docs/architecture/deployment/host-switches.md`.
- Never use `nixos-rebuild build`, because the repo mounts read-only. Never switch by hand after a
  failed build, and never re-evaluate the flake to switch.
- The script doesn't compare the host's releases with the cluster's, and gives no warning before a
  k3s restart. You see each failure only after the activation:
  - when nixie does not accept the commit's impd major, it reports itself not ready, so the health
    checks fail, and the script rolls back if they passed before the switch;
  - when a k3s restart leaves nixie down, the same checks fail, with the same rollback;
  - when the atc gateway runs another major than the daemon pin, each call it makes to that daemon
    fails, with an error that names the side to upgrade. No health check calls the gateway, so
    nothing rolls back;
  - when a session needs a secret kind that the atc daemon pin does not accept, atc refuses the
    session, and nothing rolls back.
- Expect downtime if the releases are incompatible or the activation stops or restarts k3s. When a
  compatible gateway or nixie is available, roll it out first to avoid version skew.
- The script runs these health checks before and after the activation:
  - nixie's `/health/ready` reports every readiness part and dependency ready (an advisory part
    never fails it);
  - impd reports no artifact whose disk file is missing or unreadable;
  - the host reserved all of the hugetlb pool it configures.
- When the activation or the checks after it fail, and the checks passed before, the script rolls
  the host back to the system it ran, checks again, and fails. Its last line ends with the outcome
  of the rollback. When the checks failed before the switch too, the script rolls nothing back. Then
  follow [Recover a failed switch](docs/runbooks/host-switches.md#recover-a-failed-switch) for the
  outcome.
- Before a switch that changes imp, copy impd's database with
  `bash scripts/copy-impd-db.sh <label>`. It takes a `VACUUM INTO` copy inside imp-host while impd
  runs, and records its integrity check, schema migration and imp version in `COPY-INFO`. Never tar
  the live `imp.sqlite*` files: impd runs in WAL mode, so such a copy can tear.
- A restore of impd's database is one-way, because migrations run forward only. Get the owner's
  approval first, and follow `docs/runbooks/restore-geoff-cloud.md`. The host's `/var/lib/imp` is
  empty: `tank/imp` has a legacy mountpoint inside imp-host.

## Pulumi applies

- Preview every live change first. Pulumi's `Acl` replaces the whole Tailscale policy file, so get
  the owner's review of the diff before an apply that changes it.
- The `release` job of the `Main` workflow applies each merged change to a Pulumi input once every
  test job of the run passed on `main`, over whatever the live state holds. See
  `docs/runbooks/prod-apply.md` for its runs. It applies every change, deletes and replacements
  included, but holds two kinds. Its guard holds a change to the tailnet policy for the owner's
  review of the diff, and the job holds a change that waits on a host switch, as the next bullet
  says. It runs no drift check, and its apply reverts a change made by hand to a resource the code
  declares. Make such a change in code. The host's scheduled drift check reports drift, but it skips
  every Onidel and Kubernetes resource, so nothing reports a hand change to one of those before the
  apply reverts it.
- When the `switch-host` job holds or fails, it fails the run, and GitHub skips `release`, so
  nothing applies. `release` also holds the run itself, and applies nothing, when `deployed/host`
  lacks a host input of the revision, so an apply never runs against an older host than the revision
  needs. Ship a new nixie model profile, its gateway route and its grant in one PR, and `Main`
  switches the host before it applies them.
- A change to any VM input but its name, its IPv6 setting and its firewall group, such as a new CPU
  count, fails the apply. Each such change replaces the VM, and the VM sets `protect`.
- pulumi-kubernetes replaces a Secret or a ConfigMap on any change to its data. The infra code sets
  no `metadata.name` on nixie's Secrets, so Pulumi generates their names, and each replacement takes
  a new name. Set `deleteBeforeReplace: true` on an object whose `metadata.name` the code sets, such
  as `nixie-backup-config`, the ConfigMap that keeps a copy of `deploy/nixie/config.yaml`. Without
  it, the object's replacement fails on the taken name. For the reason, see
  [the plan guard](docs/architecture/deployment/pulumi-applies.md#the-plan-guard).
- An apply, by the job or by hand, ships the images that `infra/Pulumi.prod.yaml` pins. The `Main`
  run opens a pull request that pins the files, pepys and boxxy images the run built, as
  [The images an apply ships](docs/runbooks/prod-apply.md#the-images-an-apply-ships) says.
- Never apply while the `release` job of a `Main` run of a push is running. `bun run ops:up` refuses
  then.
- Apply by hand inside a bracket of drift checks, in this order, and record both drift results:
  1. `bun run drift` from a clean checkout of the `deployed/prod` tag.
  2. `bun run ops:preview -- --refresh` from a clean `main`, or from the held revision when you
     answer a held run. Expect only the reviewed changes.
  3. `bun run ops:up -- --yes --refresh`, with the same resource selection and replacement flags as
     the preview.
  4. `bun run drift` again.
  5. Move the tag.

## Choices that need the owner

The owner runs this project through a coordinating agent that reaches each session. Its word is the
owner's sign-off.

- Escalate anything you doubt through the coordinating agent, which brings the owner in.
- Before an action that costs money, deletes data or cannot be undone, state its exact effect to the
  coordinating agent. Act only on its approval of that statement, not of a summary.
- When a permission check blocks you, only the owner in person can clear it. Tell the coordinating
  agent, so it can bring the owner in.
