# The git mirror

The host keeps a bare mirror of each public GitHub repo that a coding session on geoffcloud uses,
and serves it to imps over `git daemon`, so a new imp clones its workspace from the host. For a
workspace source that carries no credential, the atc daemon asks the mirror service for a clone URL
in place of a ref lookup on GitHub. A source with a credential never reaches the mirror: the daemon
clones it on the host and uploads the workspace. When the service answers `ok: false`, the atc
daemon clones from GitHub. For the contract and the daemon's side, including the fallback, see
[atc's clone source design](https://github.com/zgeoff/atc/pull/1453). The daemon finds the service
through `cloneMirror.socket` on the `geoffcloud` target. The host config takes that path from the
topology's git-mirror socket, never a literal, so the host, the daemon and the service share one
path. Keep the `atc-daemon` NixOS check asserting that the config.json the daemon reads holds that
value.

```mermaid
flowchart LR
  daemon[atc daemon] -->|"oRPC fetch on a Unix socket"| service[mirror service]
  github[GitHub] -->|"isolated anonymous fetch"| mirrors[(bare mirrors)]
  service --> mirrors
  mirrors -->|"git daemon in imp-host's network"| imp[imp]
  daemon -.->|"on ok: false, clone from GitHub"| github
```

## The parts

The mirror service, `git daemon` and `git-mirror-netns` run on the host, beside imp-host
([`modules/git-mirror.nix`](../../../nixos/modules/git-mirror.nix)). The service's code is
[`packages/git-mirror`](../../../packages/git-mirror/). The mirrors live on the ZFS dataset
`tank/git-mirror`, unencrypted, with the quota that `git-mirror.nix` sets, mounted at the directory
in the topology's `gitMirror` constants. The dataset sits in no backup, and Onidel never snapshots
`tank`: the service refetches what it loses. The service keeps its own state, such as each mirror's
last use and the skipped repos, in `/var/lib/git-mirror-state`, outside the mirrors' directory. The
service's limits live in
[`load-git-mirror-config.ts`](../../../packages/git-mirror/load-git-mirror-config.ts). Below, each
limit goes by its field name there, such as `answerLimitMs`. Two limits live elsewhere: `main.ts`
sets the upkeep interval, and the access hook's script sets the age limit of a visibility check.

| Unit                 | Does                                                                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `git-mirror`         | the service, as its own user, in a sandbox that writes only the mirrors' directory, its state and its socket's directory, and not `/tmp` |
| `git-mirror-netns`   | binds imp-host's network namespace to a path and adds the /32 to that namespace's loopback                                               |
| `git-mirror-daemon`  | `git daemon`, in that namespace, as a user with no write access and no capabilities                                                      |
| `git-mirror-dataset` | creates `tank/git-mirror` and sets its quota                                                                                             |
| `git-mirror-metrics` | copies the service's metrics file to node-exporter's textfile directory, because the service can write nowhere else in its sandbox       |

Imps reach `git daemon` at a fixed address, a /32 on imp-host's loopback, because each imp has its
own gateway and no shared name for the host. impd opens the daemon's port to imps alone through its
`IMP_HOST_TCP_PORTS` setting, which the host config sets from the topology's port: impd's network
setup accepts the listed ports from `imp*` interfaces and drops them on every other interface.
`git-mirror-netns` runs apart from the daemon because it needs privileges and the daemon needs none.
Each start of imp-host makes a new namespace, so both units stop and start with imp-host.

## Which repos the service mirrors

A URL matches `https://github.com/<owner>/<repo>`, with an optional `.git`, where `<owner>` matches
`[A-Za-z0-9-]{1,39}` and `<repo>` matches `[A-Za-z0-9._-]{1,100}` and is neither `.` nor `..` and
does not end in `.git`. A URL that differs only in case names the same mirror. The mirror's path
under the directory is `github.com/<owner>/<repo>.git`, in lower case, and the clone URL the service
answers ends in that path. A URL that does not match, a private repo and a host other than
github.com get `ok: false`, and atc clones them from GitHub.

## What the service answers

The service resolves the ref by the rules of atc's `resolveRemoteRef`. A ref that is a commit ID
stands for itself and wins over a pinned commit. Otherwise a pinned commit wins over the ref, with
`branch: null` when the ref is gone. The service never passes `ref` or `sha` to git as an option or
inside a refspec: it reads the mirror's refs and looks the ref up in them, and checks a commit ID
against the full-commit-ID pattern before it asks git for the commit.

| Case                                                               | Answer                                                                                 |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| the URL fails the pattern                                          | `ok: false`                                                                            |
| the repo has no mirror yet                                         | `ok: false`, and a background clone starts, unless the upkeep rules below hold it back |
| the fetch, with any wait for another fetch, passes `answerLimitMs` | `ok: false`, and the fetch runs on to its end                                          |
| the fetch fails with a missing repo, an auth demand or a redirect  | `ok: false`, and the service removes the mirror                                        |
| the fetch fails any other way, such as a network error or a 5xx    | `ok: false`                                                                            |
| the mirror lacks the pinned commit, or the commit the ref names    | `ok: false`                                                                            |
| the ref is missing and the request pins no commit                  | `ok: false`                                                                            |
| the fetch succeeds and the mirror holds the commit                 | `ok: true`, with `git://<address>:<port>/<mirror path>`                                |

`answerLimitMs` is shorter than the atc client's own time limit, so the client always gets the
answer. The service logs each `ok: false` reason with the repo's path, and writes node-exporter
textfile metrics for its answers by outcome and for the total size of the directory.

## The host fetch

Every fetch and clone runs with an allowlisted environment: `PATH`, an empty `HOME` under the
service's state directory, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null` and
`GIT_TERMINAL_PROMPT=0`. The service passes
`-c credential.helper= -c core.askPass= -c core.hooksPath=/dev/null` and `--template=`, and allows
the https protocol alone, with `http.followRedirects=false`. A repo that needs auth fails, so a
mirror never holds a repo that an imp could not fetch anonymously. Every git command takes an
argument list and never runs through a shell, and runs in a process group of its own, so a time
limit ends the command and every helper that it started.

The mirror holds `refs/heads/*` and `refs/tags/*`, and each fetch prunes refs that the upstream
deleted. A fetch updates its refs all or none. The service looks up a mirror and fetches it in one
step under the mirror's lock. A request that arrives while that step runs joins it and uses its
result. The service resolves the commit in the mirror, so a ref or a pin that names a tag gets the
tag's commit, and one that names a tree or a blob gets `ok: false`. `git daemon` may serve a mirror
while a fetch writes into it, because git writes the objects before it moves a ref.

## The mirror's upkeep

- A background clone makes a bare repo in a staging directory under the mirrors' directory, sets the
  fetch refspecs and fetches. When the fetch succeeds, the service writes `git-daemon-export-ok` and
  `public-check` into the staging repo, records the GitHub repo ID, and only then renames the repo
  into place. At startup the service removes leftover staging directories and any mirror with no
  recorded repo ID, and gives a mirror without its export marker the marker back. The clone sets
  HEAD to the default branch that GitHub's API reports.
- One background clone runs at a time, for up to `cloneLimitMs`, which covers the repo lookup, the
  fetch and the start of the rename into place. Once the limit passes, no rename into place starts.
  A rename that started before the limit finishes after it, and the cleanup of the staging directory
  waits for it. When a clone, or a later fetch, takes a mirror past `mirrorLimitBytes`, the service
  removes the mirror and skips that repo for `skipDurationMs`.
- The service starts no background clone while the mirrors total `totalLimitBytes` or more, and logs
  each clone it skips.
- The mirror keeps no reflog. When a fetch makes a tip unreachable, even a fetch that fails, the
  service keeps the tip under a hidden `refs/held/` ref for `holdMs`. The first upkeep pass after
  that removes the ref and collects the objects under the mirror's lock. A `collection-pending` file
  in the mirror stays until a collection succeeds, so a failed collection runs again on the next
  pass. An object stays at least `holdMs` after a fetch makes it unreachable, and a `git daemon`
  read that started before the fetch has `holdMs` to finish. When each collection succeeds, the
  object goes within `holdMs` plus one upkeep interval. A failed collection keeps it until a later
  pass succeeds.
- Once per upkeep interval, which `main.ts` sets, the service goes through the mirrors four at a
  time. A mirror that waits on a long fetch holds up only its own upkeep, and a mirror whose upkeep
  is still under way gets no second one. It checks each mirror's repo with an isolated anonymous
  `git ls-remote`, and removes the mirror when the repo is missing, demands auth or redirects. It
  writes the time of each passing check into `public-check` in the mirror's directory, which
  `git daemon` can read and never serves.
- The service records the GitHub repo ID from GitHub's anonymous API when it clones a mirror, and
  checks it once a day. It removes the mirror when the ID differs or none is recorded, so a new repo
  at a moved repo's old path never inherits the old repo's objects. Each fetch and each upkeep pass
  makes that check first when the last one is a day old. It writes `public-check` only while the
  check is current, judged at the time it writes, so a mirror whose check cannot run stops being
  served within the access hook's age limit.
- The service removes a mirror that no request has used for `unusedLimitMs`, under the mirror's
  lock.
- The service sets `uploadpack.allowFilter=true` and hides `refs/held` on each mirror. No mirror
  holds `objects/info/alternates`, and nothing in the directory is a symlink.

## The servers

The service's oRPC endpoint is the Unix socket in the topology, in a directory that only the
service's user and the atc daemon's group can enter. The directory is setgid, so the socket takes
the atc group. No other process can bind the socket or connect to it. The service runs as its own
user, the only one with write access to the mirrors' directory. In its sandbox, the service can
write only the directory, its state and its socket's directory. It holds no capabilities and gains
no new privileges, and it sees `/tmp` and `/var/tmp` read-only. The visibility and repo ID checks
and the cleanup run in the same sandbox. The service writes directories with mode 0755 and files
readable by all, so the `git daemon` user can read them.

`git daemon` listens on the topology address alone. It serves the directory as its base path and a
whitelist. It serves only a mirror that holds `git-daemon-export-ok`, and enables neither
`receive-pack` nor `upload-archive`. It also stops a mirror's own config from switching either on.
It runs as a user with no write access, in a root of its own that holds the Nix store paths of its
closure and the directory, bound in read-only, and holds no capabilities. It trusts the mirrors'
ownership through `safe.directory` in a global git config of its own, because git ignores that
setting anywhere else. An access hook refuses a mirror whose `public-check` is missing or older than
the age limit in the hook's script, so a repo that goes private stops being served within that limit
even when the service is down.

The daemon runs without `--strict-paths`, because with it git requires a fixed list of directories
and serves each one only by its exact path, while the mirrors come and go as the daemon runs.
Without it, git also tries the `.git` suffix, so a request for `github.com/<owner>/<repo>` reaches
the same `<repo>.git` mirror, under the same export marker and access hook. The whitelist, the
export marker and the access hook still limit what the daemon serves.

## Risks the design accepts

The isolated anonymous fetch and the visibility check keep each mirror to a repo that is public, so
an imp learns nothing it could not fetch from GitHub. These risks remain:

- a repo that goes private stays readable up to the access hook's age limit, and a clone already
  under way finishes;
- a repo that moves, and whose old path a new public repo takes, stays readable until the next daily
  repo ID check;
- the objects of a pruned ref stay up to `holdMs` plus one upkeep interval, or longer while their
  collection keeps failing, and each was public when the service fetched it;
- while `git daemon` is down, another process on imp-host's network that listens on its port is
  reachable from imps;
- every imp reaches the `git daemon` port, image builders and nixie's imps included.

## Checks

- `bun run test:git-mirror` runs the service against local fixture repos. A test-only
  `url.<fixture>.insteadOf` setting points the https URL at a fixture, and production allows https
  alone.
- The `git-mirror` NixOS check evaluates the units and builds the package. The `git-mirror-vm` check
  boots the units against a stand-in imp-host and checks that `git daemon` cannot write the
  directory, sees only its closure in the Nix store and the mirrors, serves only an exported mirror,
  serves only upload-pack even when a mirror's config asks for more, holds no capabilities and
  refuses a stale mirror, and that the service cannot write `/tmp` and only the service's user and
  the atc group reach the socket.
- The `exposure` check matches the registry's `git-mirror` entry against `IMP_HOST_TCP_PORTS` and
  against the daemon unit's address and port, in both directions
  ([firewalls](../network/firewalls.md#the-exposure-registry)).
