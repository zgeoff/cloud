# Coding sessions

The owner starts a coding session through the atc gateway. The gateway picks a daemon, which keeps the session tied to its execution target. The `geoffcloud` target runs the agent in an imp. The daemon prepares launch settings and any requested workspace in the imp, and checks any credential binding before launch.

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
    Daemon->>Impd: Prepare launch settings and any workspace
    Impd->>Guest: Run setup commands or unpack an archive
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

The execution target pairs a name with the provider that runs the agent. An imp is a microVM that impd manages on the host. A credential binding records the imp's identity and the grants that its launch settings expect.

See [identity and credentials](../network/identity-and-credentials.md) for how callers sign in and how the broker adds credentials to guest requests. See [Git clone sources](git-clone-sources.md) for how the mirror supplies a commit and when the daemon falls back.

## Gateway and daemon

The gateway accepts `atc_session_spawn` over `/mcp` and program calls over `/rpc/session/spawn`. It checks the caller's scope before forwarding the request as that client. The daemon checks the gateway's connection token separately, then refuses a principal that is absent from `principals` or cannot use the requested target. Keep both checks when adding an entry point. The gateway controls which operations a client can call, and the daemon controls where the client can run them.

The gateway routes by session or parent ID to the daemon that owns that ID. When a spawn has neither a parent nor a key binding, it uses the named daemon or `defaultDaemon`. The gateway checks the daemon's pinned state identity at the handshake and refuses a known protocol major mismatch. The host daemon resolves `defaultTarget` if the request omits a target, and refuses an unavailable target or an agent that cannot run there. The daemon records the target identity and refuses a saved session whose versioned identity differs from the target's.

The gateway records which daemon owns a spawn with an `idempotencyKey`. The daemon records success under the caller's key and rejects conflicting payloads for held keys. After an uncertain send with an `idempotencyKey`, the gateway can retry on that daemon in replay-only mode. If the daemon cannot prove the result, the gateway can return `outcome_unknown` without starting another guest.

## Workspace

Without a workspace source, the daemon uses the requested working directory as it stands. When materializing a workspace, it claims a fresh directory in the imp so it can clean up a failed checkout without removing another session's work. A caller-supplied destination for that checkout must be absolute and unused. By default the daemon picks a destination under the guest's home for a Git source and can pick another name after a collision. When cloning a path source, the daemon uses the local checkout's origin and committed revision, so uncommitted files stay on the daemon's machine.

The imp can clone a Git source itself. A request with `credentialRef` makes the daemon clone and send a clean archive because the clone credential stays on the daemon's machine. The daemon checks the name and repository host against `workspaces.gitCredentials` before reading the credential or running Git, and refuses credentials it detects in Git source URLs. Keep the clone credential out of the guest environment and the transferred checkout. The agent uses its broker grants for runtime requests.

For workspace clones, the daemon refuses submodules and Git LFS because the checkout would be incomplete. Before it accepts either a clone or an upload, the daemon checks the guest's HEAD and tracked files against the selected commit and records the workspace's source and revision. Apply `trustClonedWorkspace` only to the verified root, with an agent that supports it. The daemon refuses workspace sources on spawns made through `atcAccess` because the source can reach files or credentials on the daemon's machine.

## Agent profiles and launch

For a new imp on the `geoffcloud` target, the daemon asks impd for a guest under `harness-` from the `agent` image alias. The daemon takes a lease while preparing the imp and tries to renew it while the agent runs, so impd can refuse to put a guest to sleep while the daemon uses it. The daemon writes launch settings and hook configuration for the session, so sessions sharing an imp can have separate settings. When installing atc for hooks, the daemon uses the image's binary if the version matches the daemon's and uses its own release copy otherwise. Keep the hook binary in step with the daemon that reads its reports. See [guest images](../deployment/guest-images.md) for how the alias moves.

List the agent's profiles in `auth.profiles`, including any profile selected for an MCP server. For brokered launches, the daemon turns that selection into guest settings and impd grants. For example, `boxxy` selects the GitHub profile it needs to push, while `boxxy-review` selects a read-only GitHub profile. When creating a binding, the daemon records the new imp's identity and refuses to grant credentials to an imp it finds already at that name. A brokered sub-session on the same target can share its parent's imp if its binding matches the imp's ready binding. Keep grants at the imp boundary, because processes that share an imp can use its broker access.

The daemon refuses brokered Claude launches when the project settings it checks are unreadable or can override the sign-in. At brokered launch, the daemon checks the binding again, so a plan made before a rebind cannot start a process under the old revision. When an exec requires the broker, impd checks that the current boot has it configured and refuses to attach to a terminal started without requiring it. The daemon waits for the brokered start before it answers the spawn.

If preparation or launch fails, the daemon tries to undo completed work and can destroy an imp created by that attempt. Keep a failure whose cleanup leaves the session in doubt distinct from a refusal that left no session, so a keyed retry cannot start a second session.

On a later brokered launch, the daemon verifies the recorded imp identity and grants again. The target's `rebindChangedAuth` lets the daemon adopt a changed profile selection when the imp holds sessions of one agent entry. During automatic rebind, the daemon refuses a replacement imp with the same name or a missing grant that both bindings require. A running agent keeps the settings it started with and takes the revised settings at its next launch.
