# Coding sessions

The owner starts a coding session through the atc gateway. The gateway picks a daemon to keep the
session tied to its execution target. On `geoffcloud`, the daemon creates or verifies any credential
binding before setting up a workspace in the imp. The daemon rechecks the binding at brokered
launch.

```mermaid
sequenceDiagram
    actor Owner as Owner or calling service
    participant Gateway as atc gateway
    participant Daemon as Host daemon
    participant Impd as impd
    participant Guest as imp
    Owner->>Gateway: Request a session
    Gateway->>Daemon: Forward as the verified client
    Daemon->>Impd: Create or verify the imp
    Note over Daemon: Set up any credential binding
    Daemon->>Impd: Prepare launch settings and any workspace
    Impd->>Guest: Run setup commands or unpack an archive
    Note over Daemon: Recheck the binding for brokered launch
    Daemon->>Impd: Start the agent
    Impd->>Guest: Open the agent terminal
    par Spawn reply
        Daemon-->>Gateway: Return the session descriptor
        Gateway-->>Owner: Return the gateway session ID
    and Terminal output and hooks
        Guest-->>Impd: Send terminal output and hook reports
        Impd-->>Daemon: Relay output and reports
    end
```

An execution target has a name and identifies the provider that runs the agent. An imp is a microVM
that impd manages on the host. The daemon records the imp's identity and the grants expected by the
imp's launch settings in a credential binding.

See [identity and credentials](../network/identity-and-credentials.md) for how callers sign in and
how the broker adds credentials to guest requests. See [Git clone sources](git-clone-sources.md) for
how the mirror supplies a commit and when the daemon falls back to the original repository.

## Gateway and daemon

The gateway accepts `atc_session_spawn` over `/mcp` and program calls over `/rpc/session/spawn`. It
checks the caller's scope before forwarding the request as that client. The daemon checks the
gateway's connection token separately, then rejects the request if the principal is missing from
`principals` or lacks access to the requested target. Keep both checks when adding an entry point.
The gateway controls which operations a client can call, and the daemon controls where the client
can run them.

The gateway uses the session or parent ID to route the request to the daemon that owns the ID. When
a spawn has no parent or binding for its key, the gateway uses the named daemon or `defaultDaemon`.
The gateway checks the daemon's pinned state identity during the handshake and rejects the
connection if it knows the protocol major versions differ. If the caller omits a target, the host
daemon resolves `defaultTarget`. The daemon rejects the request if the target is unavailable or the
agent cannot run there. The daemon records the target identity and refuses a saved session whose
versioned identity differs from the target's.

When a spawn includes an `idempotencyKey`, the gateway records which daemon owns the spawn. The
daemon records success under the caller's key and rejects conflicting payloads for held keys. If the
gateway cannot tell whether a send with an `idempotencyKey` succeeded, it can retry on the same
daemon in replay-only mode. If the daemon cannot prove the result, the gateway can return
`outcome_unknown` without starting another guest.

## Workspace

Without a workspace source, the daemon uses the requested working directory as is. When the daemon
sets up a workspace, it claims a fresh directory in the imp so it can clean up a failed checkout
without removing another session's work. A caller-supplied destination for that checkout must be
absolute and unused. By default the daemon picks a destination under the guest's home for a Git
source and can pick another name after a collision. When cloning a path source, the daemon uses the
local checkout's origin and committed revision, so uncommitted files stay on the daemon's machine.

The imp can clone a Git source itself. If the caller supplies `credentialRef`, the daemon clones the
repository and sends a clean archive to the imp so the clone credential stays on the daemon's
machine. The daemon checks the name and repository host against `workspaces.gitCredentials` before
reading the credential or running Git, and refuses credentials it detects in Git source URLs. Keep
the clone credential out of the guest environment and the transferred checkout. The agent uses its
broker grants for runtime requests.

For workspace clones, the daemon refuses submodules and Git LFS because the checkout would be
incomplete. Before it accepts either a clone or an upload, the daemon checks the guest's HEAD and
tracked files against the selected commit and records the workspace's source and revision. Apply
`trustClonedWorkspace` only to the verified root, with an agent that supports it. The daemon rejects
spawn requests through `atcAccess` that include a workspace source because the daemon can access
local files or credentials when preparing a workspace.

## Agent profiles and launch

For a new imp on the `geoffcloud` target, the daemon asks impd for a guest under `harness-` from the
`agent` image alias. The daemon takes a lease while preparing the imp and tries to renew it while
the agent runs, so impd can refuse to put a guest to sleep while the daemon uses it. The daemon
writes launch settings and hook configuration for the session, so sessions sharing an imp can have
separate settings. When installing atc for hooks, the daemon uses the image's binary if its version
matches the daemon's. Otherwise, the daemon uses the binary from its own release. Keep the hook
binary in step with the daemon that reads its reports. See
[guest images](../deployment/guest-images.md) for how the alias moves.

List the agent's profiles in `auth.profiles`, including any profile selected for an MCP server. For
brokered launches, the daemon uses the selected profiles to set guest configuration and impd grants.
For example, the `boxxy-build` agent selects the GitHub profile it needs to push, while the
`boxxy-read` agent selects a read-only GitHub profile. When creating a binding, the daemon records
the new imp's identity and refuses to grant credentials if an imp with that name already exists. A
brokered sub-session on the same target can share its parent's imp if its binding matches the imp's
ready binding. Keep grants at the imp boundary, because processes that share an imp can use its
broker access.

The daemon refuses brokered Claude launches when the project settings it checks are unreadable or
can override the sign-in. At brokered launch, the daemon checks the binding again, so it cannot
start a process with the old revision from a plan made before a rebind. When an exec requires the
broker, impd checks that the broker is configured for the current boot and attaches only to
terminals that required the broker at startup. The daemon waits for the brokered start before
replying to the spawn request.

If preparation or launch fails, the daemon tries to undo completed work and can destroy an imp
created by that attempt. If cleanup leaves the daemon unsure whether a session exists, handle that
failure separately from a refusal that left no session, so a retry with the same key cannot start a
second session.

On a later brokered launch, the daemon verifies the recorded imp identity and grants again. With
`rebindChangedAuth` enabled on the target, the daemon can adopt a changed profile selection when the
imp holds sessions for one agent entry. During automatic rebind, the daemon refuses to rebind if it
finds a replacement imp with the same name or if a grant required by both bindings is missing. A
running agent keeps its original settings and uses the revised settings at its next launch.

## Skills folders

A session that loads skills reads them from a folder on the daemon's host,
`/var/lib/boxxy-skills/<commit>/`, which holds the public repo `zgeoff/skills` at that commit. hq
pins a full commit hash of that repo's `main`, and the boxxy server gives the daemon the folder's
path in its spawn request. The `boxxy-skills` unit keeps the folders, at boot and then on a timer,
as a user of its own that writes only its state directory.

Each run fetches `main` into a bare clone at `/var/lib/boxxy-skills/.repo.git`. It keeps a folder
for every commit on `main` whose committer date falls in a recent window, and for the newest few
commits, whatever their age. The window, the count and the interval are options of
`nixos/modules/boxxy-skills.nix`. It exports each missing folder with `git archive` into a temporary
folder and renames it to the commit's hash only after the export succeeds, so a folder under a
commit's name is always whole. Folders and files are read-only and readable by every user. The unit
removes each folder named for a commit it does not keep, unless `current` links to it, and leaves
everything else. A failed fetch leaves every folder as it is and fails the unit, and the timer
retries at the next interval. After each run that succeeds, the unit writes the time as a
node-exporter textfile metric, and the `BoxxySkillsStale` alert fires when an hour passes without
one.

A spawn whose pin has no folder fails with an error that shows the missing path. Each folder is a
full checkout and counts toward the host's disk use.

When a caller other than boxxy starts a session, the session loads every skill in the folder of the
newest commit. The `claude` and `codex` entries name them all with one path,
`/var/lib/boxxy-skills/current/skills/*`, through a link that the unit moves after each export. A
skill added, renamed or removed in `zgeoff/skills` needs no change here.
