# Smoke-test the atc gateway

After a change to the gateway, the cloud daemon, its agents or the agent image, start a brokered
Claude session through the gateway. Verify that Claude completes a turn in a fresh imp. Check which
guest image the imp uses and which binary runs the hooks. After cleanup, confirm that the session
and imp are gone. See [Coding sessions](../architecture/compute/coding-sessions.md) for how the
gateway, daemon and imp work together.

## Run the smoke

Use an atc MCP client signed in to the gateway with the `read`, `spawn`, `transcript` and `kill`
scopes and access to the daemon's `geoffcloud` target. You need SSH access as `root` on `geoffcloud`
for the host checks.

1. Call `atc_spawn_options_get`. Under `daemons.geoffcloud`, expect the `geoffcloud` target to be
   available and listed in `claude`'s `spawnTargets`, with `brokerAuth: true` for `claude`. Use
   `spawnTargets` to check whether Claude can run in the imp. The `installed` field reports whether
   Claude is installed on the daemon host.

2. Call `atc_session_spawn` with the arguments below. Use the pinned checkout to keep project hooks
   out of the test. Omit `cwd` so atc chooses the checkout directory.

   ```json
   {
     "daemon": "geoffcloud",
     "target": "geoffcloud",
     "agent": "claude",
     "name": "harness-smoke",
     "workspace": {
       "kind": "git",
       "url": "https://github.com/octocat/Hello-World",
       "ref": "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d"
     },
     "trustClonedWorkspace": true,
     "prompt": "Write smoke-ok to smoke.txt, run cat smoke.txt, then run gh api user --jq .login."
   }
   ```

   Expect a session with the checkout as its `cwd`. Save the returned session ID and imp name
   (`host.name`).

3. Check the guest image and the hook binary on the host.

   ```bash
   ssh root@geoffcloud podman exec imp-host impz image ls
   ssh root@geoffcloud podman exec imp-host impz ls
   ssh root@geoffcloud journalctl -u atc-daemon --since -10min | grep -F 'runs hooks through'
   ```

   In the imp list, check that the recorded imp uses the image with the `agent` alias. Find the
   journal line for that imp and check that the hook binary matches the daemon's atc version. If the
   image ships that version, expect `/usr/local/bin/atc`. Otherwise expect a copy of the daemon's
   binary.

4. Check the session with `atc_session_get` until `result` contains Claude's final reply. If Claude
   asks for tool permission, read and answer the menu with `atc_terminal_choose`. If the turn fails
   or Claude asks for folder trust, go to step 5 and count the run as failed. For a finished turn,
   call `atc_transcript_read` with `detail: "full"`. Expect `smoke-ok` from `cat` and a GitHub login
   from `gh` in the tool results.

5. Clean up even if a check failed. Verify the session ID before proceeding. When you confirm the
   call, you destroy the imp and all its files. Call `atc_session_forget` with the session ID and
   `stop: true` to get a `confirmToken`. Repeat the call with the token and expect `forgotten: true`
   and `destroyed: true`.

6. Call `atc_sessions_list`. Expect the `geoffcloud` daemon to be up and the session ID to be
   absent. Run `ssh root@geoffcloud podman exec imp-host impz ls` again. Expect the list to omit the
   recorded imp name.
