# Smoke-test the atc gateway

After a change to the gateway, the cloud daemon, its agents or the agent image, start a brokered
Claude session through the gateway. Verify that Claude completes a turn in a fresh imp. Check the
imp's guest image and the binary that runs the hooks. After cleanup, confirm that the session and
imp are gone. See [Coding sessions](../architecture/compute/coding-sessions.md) for how the gateway,
daemon and imp work together.

## Run the smoke

Sign in to the gateway with an atc MCP client. Use the `read`, `spawn`, `transcript` and `kill`
scopes and make sure you have access to the daemon's `geoffcloud` target. For the host checks, you
need SSH access as `root` on `geoffcloud`.

1. Call `atc_spawn_options_get`. Check for `available: true` and `brokerAuth: true` on the
   `geoffcloud` target under `daemons.geoffcloud`. In the `claude` agent entry, check for
   `brokerAuth: true` and verify that `spawnTargets` includes `geoffcloud`. Read `installed` to see
   whether Claude is installed on the daemon host.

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

   In the imp list, check that the imp you recorded uses the image with the `agent` alias. In the
   journal line for that imp, check that the hook binary matches the daemon's atc version. If the
   image ships that version, expect `/usr/local/bin/atc`. Otherwise, expect a copy of the daemon's
   binary.

4. Call `atc_session_get` until you see Claude's final reply in `result`. If Claude asks for tool
   permission, read and answer the menu with `atc_terminal_choose`. If the turn fails or Claude asks
   you to trust the folder, mark the run as failed and go to step 5. When Claude finishes the turn,
   call `atc_transcript_read` with `detail: "full"`. Check the tool results for `smoke-ok` from `cat`
   and a GitHub login from `gh`.

5. Clean up even if a check failed. Verify the session ID because confirming the call destroys the
   imp and all its files. Call `atc_session_forget` with the session ID and `stop: true` to get a
   `confirmToken`. Repeat the call with the token and check for `forgotten: true` and
   `destroyed: true`.

6. Call `atc_sessions_list`. Verify that the `geoffcloud` daemon is up and that the session ID is
   absent. Run `ssh root@geoffcloud podman exec imp-host impz ls` again. Verify that the imp name
   you recorded is absent.
