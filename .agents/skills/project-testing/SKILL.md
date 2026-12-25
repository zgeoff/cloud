---
name: project-testing
description:
  'The test facts of the cloud repo, the testing rules it replaces, and its harnesses: the stand-ins
  that keep tests off the real hosts, the tests of shell scripts and Docker images, the infra and
  health-check test utils, and the stub runner of the TypeScript operator scripts. Load it beside
  testing before you write or review a test in cloud.'
metadata:
  kind: rule-set
---

# cloud testing

## References

- [provider-go.md](./references/provider-go.md): before you write or review a Go test in
  `provider/`.
- [nixos-checks.md](./references/nixos-checks.md): before you write or review a NixOS check or a
  restore rehearsal in `nixos/checks/`.

## Facts

| Fact          | Where                                                                                                                                                                                                                                                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Test commands | [`rig.config.ts`](../../../rig.config.ts) holds each test command's file suffix and per-test timeout. `bun run test:e2e` runs the journeys in `scripts/e2e/` through `rig e2e`, which first builds each program that `rig.config.ts` declares, and `bun run test` leaves them out                                                                                                                                   |
| Test utils    | the `src/test-utils/` folder of the package, such as [`infra/src/test-utils/`](../../../infra/src/test-utils/) or [`scripts/src/test-utils/`](../../../scripts/src/test-utils/); [`scripts/src/test-utils/shell/`](../../../scripts/src/test-utils/shell/) for the helpers written in shell; [`nixos/checks/test-utils/`](../../../nixos/checks/test-utils/) for a NixOS check |

## Departures

- Assert a Go test with testify's `assert` and `require`, in place of the gotest.tools or go-cmp
  in the "Assertions" section of the `testing` skill's "Go testing" reference. Every
  provider test uses testify, and a second library would split the suite.

## Suites in CI

- Give a test that needs Docker, KVM or a downloaded tool a lane's file suffix, such as
  `<name>.images.test.ts`, so `bun run test` leaves it out. The lanes and their
  time limits are in [`rig.config.ts`](../../../rig.config.ts). Run one file of a lane with
  `bun run test:<lane> <file>`.
- Name a lane's test in the package script that its CI job runs, such as `test:nixie-config`.
- When a slow test starts to read a new file, add that file's path to the `run-when-changed` globs of
  its job's entry under `slow-tests` in [`ci.yml`](../../../.github/ci.yml), if it has one.
  `main.yml` runs a slow test only when one of its paths changes.
- Read the `nixos-checks` job of the `Main` run after you merge a change to a check's inputs. It
  blocks neither the merge nor [`switch-geoffcloud.sh`](../../../scripts/switch-geoffcloud.sh),
  so a commit whose checks failed reaches the host at the next switch.
- Run `git config maintenance.auto false` in each git repository that a test in any language
  creates, a bare origin included. Git's background repack can write into the repository while the cleanup removes it.

## Real hosts

The scripts under test operate the live host, so a slip here changes production. Never let a case
reach a real host, the tailnet, 1Password, Onidel, Cloudflare, the Pulumi state or the internet.
When a test needs a download, fetch it in a build step before the tests, and fetch pinned inputs
only.

- Never run `ssh`, `scp`, `sftp`, `rsync` or `tailscale` against a destination that isn't loopback.
  OpenSSH reads the config in the passwd home, not `$HOME`, so `ssh root@geoffcloud-ovh` in a test
  reaches the real host.
- In a bun test, run a shell script only through `runBashScript` from `@zgeoff/testing/bin`, unless the
  script needs the real Docker. `runBashScript` stands in for those five tools, and the script sees
  only the commands and variables the test names.
- Hand a call to the real `ssh` only for a loopback destination, through
  [`createStubLoopbackSsh`](../../../scripts/src/test-utils/create-stub-loopback-ssh.ts). Hand a call
  to the real `docker` only for a socket in the test's own folder, through
  [`createStubLoopbackDocker`](../../../scripts/src/test-utils/create-stub-loopback-docker.ts).
- Produce a failure from real state on loopback when real state can produce it, such as a dead port
  (`127.0.0.1:1`) or a missing socket.
- Run a script that a file mode should refuse through
  [`writeFileModesScript`](../../../scripts/src/test-utils/write-file-modes-script.ts). Root ignores file
  modes, and the imp agent sessions run as root.
- Stand in for `getent hosts` and for curl to a URL that isn't loopback. In the `getent` stand-in's
  own test, call the real `getent` with `-s files`, which reads the hosts file and never asks DNS.
- Run the real `gh` only with `GH_TELEMETRY=0 DO_NOT_TRACK=1 GH_NO_UPDATE_NOTIFIER=1`, so it sends
  no telemetry and makes no update check.
- Give a TLS stand-in's certificate to the client through `SSL_CERT_FILE`, with `SSL_CERT_DIR` set to
  an empty case folder, so the client trusts that certificate and no system one.

## infra

- Put the logic of a module that creates resources in an exported `build*`, `require*`, `find*` or
  `to*` function in its own file, and test that function.
- Pass [`buildStubConfig`](../../../infra/src/test-utils/build-stub-config.ts) where the code takes a
  Pulumi `Config`. Only `index.ts` builds `Config` and reads the environment.
- Read an `Output` with [`resolveOutput`](../../../infra/src/test-utils/resolve-output.ts). Assert its
  secrecy in its own assertion, with Pulumi's `isSecret`.
- Pass an `Output` input by reference, with `output('<value>')`, and put the same object in the expected
  literal, so `toStrictEqual` fails when a builder rebuilds it.
- Use a typed jest-extended matcher, such as `expect.toBeFunction()`, or a typed `expect.toSatisfy`,
  in place of `expect.any` or `expect.stringMatching`. Those two return `any`, which the lint rule
  `no-unsafe-assignment` refuses inside a literal.
- Run `pulumi preview` in a test only as
  [`create-cluster-provider.pulumi.test.ts`](../../../infra/cluster/create-cluster-provider.pulumi.test.ts)
  does: a fixture program, a local state backend and a Kubernetes provider that renders to files, in
  the `pulumi` lane, which `bun run test:pulumi` runs after `bun run ci:install-pulumi-cli`.

## The health-check worker

- Test the worker through
  [`makeScheduledHandler`](../../../workers/health-check/make-scheduled-handler.ts). Pass it an
  object whose `log` records each message, and never replace the global console.
- Use [`buildStubR2Bucket`](../../../workers/health-check/src/test-utils/build-stub-r2-bucket.ts) for the
  bucket.
- Seed probe targets and read sent alerts through the stores in
  [`src/test-utils/`](../../../workers/health-check/src/test-utils/). The preload in the worker's
  [`bunfig.toml`](../../../workers/health-check/bunfig.toml) fails a test on any request that
  matches no MSW handler. The worker turns a failed probe into a "down" status, so without that preload an
  unmatched request would pass as a probe result.
- Make a dead target with a per-test MSW `passthrough()` to `127.0.0.1:1`.

## Operator scripts

Follow these rules for the TypeScript scripts in `scripts/`, and for the TypeScript tests of the bash
scripts in `scripts/host/`.

- Run every subprocess of a TypeScript script through the script's injected `Runner`. In a test, pass
  [`buildStubRunner`](../../../scripts/src/test-utils/build-stub-runner.ts), which exits 97 with
  `unexpected: <argv>` on any call that no stand-in handles.
- Stand in for a remote tool with a `build-stub-<tool>.ts` file in `scripts/src/test-utils/`. Match the
  real tool's exit codes and messages, and cite the docs or code you took them from.
- Run a local tool that touches only the case's files, such as git or tar, through
  [`buildRealProgramHandler`](../../../scripts/src/test-utils/build-real-program-handler.ts). Run git
  with the environment that [`createSeededGitOrigin`](../../../scripts/src/test-utils/create-seeded-git-origin.ts)
  returns.
- Test a script in `scripts/host/` with real bash against loopback stand-ins, such as the test impd
  of [`startScriptsImpd`](../../../scripts/src/test-utils/start-scripts-impd.ts), because the script
  travels on ssh's stdin and has no `Runner`.
- Assert that no secret appears in any recorded argv, and that each secret reaches its call on
  stdin.

## Shell scripts

To test a shell script, follow the `testing` skill's "Shell script testing" reference, with these
additions.

- Call `createStubBin` through a `create-stub-<thing>.ts` helper in
  [`scripts/src/test-utils/`](../../../scripts/src/test-utils/), with its own test, when two test files need
  the same stand-in. Search there before you write one.
- Match the real tool's exit codes and messages in a stand-in, and cite the docs or code you took them
  from, with the tool's version and the date. When the real output differs between CI's version and a
  developer's, pass the test when the output matches either version exactly.
- Write a helper in shell, in [`shell/`](../../../scripts/src/test-utils/shell/), only for a NixOS check
  or a container, which can't load a TypeScript helper, or to wrap a whole test run, as
  `with-fixture-images.sh` does. Test it in bun, in a `<file>.test.ts` beside it.

Of the shell helpers, call only `wait_for` in a NixOS check's cases, because
[`build-shell-lib-source.nix`](../../../nixos/checks/test-utils/build-shell-lib-source.nix) copies
only `wait-for.sh` into the checks.

## Docker tests

- Read the image a test runs from the variable that its package script sets, with
  [`readRequiredEnv`](../../../scripts/src/test-utils/read-required-env.ts), which fails a run without it.
  Never skip a Docker test.
- Run a test that uses the atc gateway's images under
  [`with-fixture-images.sh`](../../../scripts/src/test-utils/shell/with-fixture-images.sh), which builds
  them once and shares them between the files it runs.
- Put `$FIXTURE_RUN` or [`createRunID`](../../../scripts/src/test-utils/create-run-id.ts) in every container
  and volume name, so two runs on one Docker daemon never share a name.
- Register each container, volume and network with
  [`registerDockerCleanup`](../../../scripts/src/test-utils/register-docker-cleanup.ts) before you create it.
- Run each image with the user and security settings that production gives it.
