---
name: project-ci-design
description:
  'The CI facts of the cloud repo, the ci-design rules it replaces, and how to add a job behind its
  one required check. Load it beside ci-design before you add, change or review a workflow or a job
  in cloud.'
metadata:
  kind: rule-set
---

# cloud CI design

## Facts

| Fact            | Where                                                                              |
| --------------- | ---------------------------------------------------------------------------------- |
| Test budget     | 1 min                                                                              |
| Required checks | `gh api repos/zgeoff/cloud/rules/branches/main`, the `required_status_checks` rule |

## Departures

Two workflows test each change to cloud: [`pr.yml`](../../../.github/workflows/pr.yml) on a pull
request, and [`main.yml`](../../../.github/workflows/main.yml) on a push to main, each night and on
a dispatch. [`ci.yml`](../../../.github/ci.yml) holds the package scripts that both run and the
`slow-tests` that `main.yml` picks. A third workflow,
[`host.yml`](../../../.github/workflows/host.yml), checks and switches the hosts on a push to main,
and only checks them each night and on a dispatch.

- Add a package script that every pull request must pass to `scripts` in `ci.yml`. The shared
  `checks.yml` runs them in one step, in the order listed, with a read-only token. A script that
  needs a tool installs it for itself, because a step's `PATH` change reaches only later steps.
- Add a check that needs the pinned Nix image or a token that reads packages as a step of
  [`nix-lint.yml`](../../../.github/workflows/nix-lint.yml). Both workflows call it.
- Add a slow test as a job in `main.yml` and as an entry under `slow-tests` in `ci.yml`, with the
  `run-when-changed` globs of every path the test reads. Gate the job on its own key in the
  `pick-tests` output. `ci-config.test.ts` fails when the two lists differ or a glob matches no file.
- Give a job that builds, stores or pins an image the entry `always-except-image-pins`, not the
  `always` that ci-design asks for. When a push changes nothing since the last passed run but pins
  listed under `image-pins` in `ci.yml`, it skips the job, because an earlier run built and tested
  those images. List a pin there only when this repo's or nixie's `Main` run tested what it names,
  and every slow test that reads it is `always`. Such a push skips `nix-lint` too, so keep the
  `check:image-pins` step of the `release` job, which checks the pins on such a push.
- Skip no job of `main.yml` through a gate file, and add no `decide` job there. `pick-tests` decides
  from `ci.yml`.
- Run no slow test on a pull request. The NixOS checks run in `host.yml`, once a day and on each
  push while a server needs a switch.
- Keep each job that applies or publishes in `main.yml`, gated on `github.event_name == 'push'`. Run
  the `release` job in the `release` environment, and have it need every test job.
- Keep the NixOS checks and the host switches in [`host.yml`](../../../.github/workflows/host.yml),
  away from `main.yml`, so a slow or failing check of the host never holds back an app's deploy. On
  a push where neither server needs a switch, `host.yml` runs only
  its `decide` job.
- Keep `switch-host` and `release` in one concurrency group, `release`, so that no switch checks
  nixie's health halfway through its rollout.
- Switch the host in the `switch-host` job of `host.yml`, in its own environment,
  `host-switch`, which admits `main` alone. Switch the home server after it in the `switch-home` job,
  in the same environment and with the same scripts. The tailnet lets only those jobs' identity SSH
  to either server as root, so give no other job the OIDC
  subject
  `repo:zgeoff@3013783/cloud@1401220477:environment:host-switch`. The Tailscale credential also pins
  the workflow file, so change the credential's `workflow_ref` claim when you move the jobs to
  another file. The repo issues subjects with its owner and repo IDs (`use_immutable_subject`), so a
  renamed repo never matches an old credential.
- Run each step script of `switch-host` and `switch-home` as `bash scripts/<name>.sh`, not as
  `bun run --silent ci:<name>`. Each job installs no Bun and no packages, and runs only bash,
  git, ssh and the pinned Nix image, so no code fetched at run time gets root access to its server.
- Publish the atc gateway images in the `store-images` job, from the checked-in tag in
  `images/atc-gateway/versions.env`, and not from the run's commit. The gateway's tag is an atc
  release, which the restore Jobs and the host switch read, and the registry holds each tag once.
  The same job pushes the files, pepys and boxxy images under the commit.
- Open the pull requests that pin new digests in the `pin-atc-gateway-images` job, as the release
  check app, and merge them through `release-bump-merge.yml`. Never commit to `main` from a push
  run, so each pin is a reviewed change that CI runs on, and the `release` job applies what `main`
  holds.
- Fail the push run of `main.yml` when the `release` job's guard holds the plan, in its last
  step, `Fail the held run`. This departs from failing a job only over its own work: a later push
  holds on an earlier commit's unanswered change, and fails too.
  A held run that passed looked like a deployed commit while prod stayed behind main.
- Move the `deployed/prod` tag in the `release` job with a token minted from the `zgeoff-cloud-deploy-tag`
  app (`DEPLOY_TAG_APP_CLIENT_ID` and `DEPLOY_TAG_APP_PRIVATE_KEY`, in the `release` environment),
  and use it for that step only. `GITHUB_TOKEN` cannot move a tag across a commit that changed
  `.github/workflows/`, so the job keeps `contents: read`.
- Run the offline alert checks as steps of `nix-lint.yml`, outside `checks`. They need pinned tool
  binaries from a cache, and `checks` can restore no cache.
- Fail the `bun-pins` job, which runs every 6 hours in
  [`release-check.yml`](../../../.github/workflows/release-check.yml), when another public zgeoff
  repository pins a Bun that the agent image lacks. This departs from failing a job only over its
  own work: the other repository's change turns the job red, and only a change in cloud adds that
  Bun. Follow [Bun versions](../../../docs/runbooks/agent-image.md#bun-versions) to add it.

## The required check

The `main` ruleset requires one check: `pr / checks`, which the `pr` job of `pr.yml` reports. That
job needs `checks` and `nix-lint`, always runs, and is the only job in `pr.yml` with a write token.

Never make a `Main` job a required check. The `Main` workflow runs after the merge.
