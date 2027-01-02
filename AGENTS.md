# Agent Guidelines

Infrastructure as code for `geoff.cloud`, the owner's general-purpose private cloud on the tailnet.
Read [the architecture overview](docs/architecture/overview.md) for how the system fits together,
and [the docs index](docs/README.md) for the rest. Linear holds the planned work.

## Vision

Aim every design, build and review decision at these goals:

- geoff.cloud runs your projects and the agents that build them, and running something new takes one
  PR.
- Every machine you own joins the same cloud: the OVH server today, the home host next, and whatever
  comes after.
- The cloud keeps itself current: it picks up each release of your projects and applies it without a
  step from you.
- The whole estate is code in this repo, so an agent can change anything you can, through the same
  PR.

## Required reading

Load the skills for the work before you start it.

| Work                                                           | Skills                                 |
| -------------------------------------------------------------- | -------------------------------------- |
| Writing, reviewing or renaming TypeScript                      | `code-style`, `project-code-style`     |
| Designing, writing or reviewing tests                          | `testing`, `project-testing`           |
| Adding, changing or reviewing a workflow or a job              | `ci-design`, `project-ci-design`       |
| Writing any committed prose, such as docs, skills or this file | `docs-writing`                         |
| Writing or editing a skill                                     | `skill-writing`, `cold-read`, `deslop` |

When you write or edit a skill, do every step in the "Check it" section of `skill-writing`, and fill
in the `## Checks` section of the PR template. Load `skill-writing`, `cold-read` and `deslop` from
your agent's own install, because this repo keeps no copy of them.

## Code

- Pin exact versions, with no `^` or `~` ranges. `bun add` saves exact versions. Check each version
  you write by hand.
- Change a port, CIDR, tailnet address or tag that the host, infra, the scripts and the images share
  in `packages/topology/`, never at a reader.
- Never edit `sdk/onidel/` by hand. Regenerate it with `bun run sdk:gen`.
- Never add an `oxlint-disable-next-line zgeoff/import-zones` comment to make an import pass. Change
  the import, or change the zones in [`.oxlintrc.json`](.oxlintrc.json) in a PR that reviews the
  boundary.

## Commands

- Rerun the test files you're working on by naming them, as the `project-testing` skill says. Leave
  folders, lanes and whole suites to CI, because on a small host they are slow and can time out
  tests your change didn't break.
- Run `bun run lint` and `bun run typecheck` over the whole repo before a push. Use `bun run format`
  to fix formatting.
- Fix what the lefthook hooks report. The pre-push hook runs the related tests and the docs checks,
  so don't run `bun run test:related` by hand first. Run `bun run check:docs` when a skill you load
  says to.
- Leave the heavier checks to CI, such as the type-aware `bun run lint:full`, because the host may
  have little memory. `lint:full` runs through `tsrs-lint`, because stock tsgolint runs out of
  memory under 2 GiB.
- When an operator action has a `bun run ops:<verb>` script, such as a host switch, a workflow
  dispatch or an apply, run that script, never the script or workflow behind it. See
  [Find an operator command](docs/runbooks/prod-apply.md#find-an-operator-command).

## Public repo and secrets

- This repo is public. Secrets live in the 1Password `cloud-deploy` vault, and a few other items
  stay in `cloud`. `.env` holds only `op://` references. Resolve them with
  `op run --env-file=.env -- <command>`.
- Never print a secret, and never log a whole Onidel VM object, because the API returns the root
  password.
- Never put a secret in the command line of an SSH session to the host, including the `kubectl`
  arguments and inline scripts it runs, because
  [the command line reaches Loki](docs/architecture/operations/health-and-alerts.md#logs-and-sign-in-events).
  Send it on SSH's stdin, or read it from a root-only file on the host.
- Keep a new service host-local or on the tailnet by default. To give it a public route, such as a
  tunnel hostname or a public DNS record, state the reason in its PR.

## Host safety

- Never write to either NVMe drive of the host directly, because each holds the system and half of
  the ZFS pool `tank`, with imp's data. ZFS commands on `tank`, such as `zpool trim tank`, are fine.
  The two exceptions, each with the owner's approval, are a drive that you take out or put in, as
  [Replace a drive](docs/runbooks/replace-a-drive.md) says, and a `tank` that is lost, as
  [Recover the data pool](docs/runbooks/restore-geoff-cloud.md#recover-the-data-pool) says.
- Never reinstall the host with OVH's reinstall, from the control panel or the API, because it wipes
  both drives, `tank` included. Follow [Install the OVH server](docs/runbooks/ovh-server.md), which
  keeps `tank`.
- Never run `flush ruleset`, and keep `networking.nftables.flushRuleset` off. A flush drops
  [the tables of imp, k3s and Podman](docs/architecture/network/traffic.md#host-firewall-and-pod-policies).
- Never declare in Pulumi the DNS records that impd owns, which are listed in
  [Tailnet ingress and host ports](docs/architecture/network/traffic.md#tailnet-ingress-and-host-ports).
- Never tar impd's live `imp.sqlite*` files, because the copy can tear. Take a copy with
  `bash scripts/copy-impd-db.sh <label>`.
- Before you restore impd's database, ask the owner: "May I restore impd's database from the copy?
  Every change made in impd since the copy is lost." Follow
  [Restore geoff.cloud](docs/runbooks/restore-geoff-cloud.md#2-roll-impds-database-back). The
  automatic rollback of a failed switch needs no approval.

## Changes that need approval before the merge

Anything merged deploys, with no later stop. Get the owner's approval on the pull request before you
merge a change to the tailnet policy, the open ports or the disk layout, or a change that removes a
`protect`.

## Host switches

The `Host` run switches the host, and then the home server, when merged commits change that server's
inputs. The `Main` run deploys the apps without waiting for the host's checks. When an app needs a
change to the host, merge the host's change first, and merge the app's once the host runs it. See
[how host switches work](docs/architecture/deployment/host-switches.md). For the home server, follow
[Run the home server](docs/runbooks/home-server.md). The rules below are for the host, geoffcloud.

- Switch by hand only to recover a failed switch or roll the host back. Follow
  [the host switch runbook](docs/runbooks/host-switches.md), and run `bun run ops:switch-host` from
  a clean checkout of `main`. The one exception is
  [the rollback by one generation](docs/runbooks/restore-geoff-cloud.md#3-roll-the-host-back-one-generation),
  which runs as root on the host.
- Never use `nixos-rebuild build`, because the repo mounts read-only. Never switch by hand after a
  failed build, and never re-evaluate the flake to switch.
- Expect downtime when the activation stops or restarts k3s, or when the host's releases are
  incompatible with the cluster's. The switch warns about neither. When a compatible gateway or
  nixie is available, roll it out first.

## Pulumi applies

The `release` job of the `Main` run applies merged changes to Pulumi inputs, deletes and
replacements included, and waits for nobody. See
[how applies work](docs/architecture/deployment/pulumi-applies.md).

- Preview every live change first, as
  [Preview a change before merging](docs/runbooks/prod-apply.md#preview-a-change-before-merging)
  says.
- Read the whole diff of a change to the tailnet policy, because Pulumi's `Acl` replaces the whole
  Tailscale policy file.
- Change a declared resource in code, because the next apply reverts a change made by hand.
- Read
  [what fails the preview](docs/architecture/deployment/pulumi-applies.md#what-fails-the-preview)
  before you change a VM input, or a Secret or ConfigMap with a fixed name. Some of those changes
  fail the apply.
- Never apply while a `Main` or `Host` run of a push is unfinished. `bun run ops:up` refuses only
  for a `Main` run.
- When you apply by hand, follow [the runbook](docs/runbooks/prod-apply.md#apply-by-hand). It checks
  for drift before and after the apply. Record the results before you move the tag.

## Choices that need the owner

The owner runs this project through a coordinating agent that reaches each session. Its word is the
owner's sign-off.

- Escalate anything you doubt through the coordinating agent, which brings the owner in.
- Before an action that costs money, deletes data or cannot be undone, state its exact effect to the
  coordinating agent. Act only on its approval of that statement, not of a summary.
- When a permission check blocks you, only the owner in person can clear it. Tell the coordinating
  agent, so it can bring the owner in.
