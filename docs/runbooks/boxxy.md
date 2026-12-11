# Operate Boxxy

Prepare the atc gateway, daemon and broker before you send work to Boxxy. Add GitHub and Pepys
access before you enable the features that need them. Use the owner listener to set up sign-in and
notices. Keep work paused while the active rules are unsafe. Keep Boxxy stopped after an incomplete
restore. See [identity and credentials](../architecture/network/identity-and-credentials.md) and
[backup and recovery](../architecture/data/backup-and-recovery.md).

## Deploy or change worker access

1. If either gateway pin lacks atc service-token support, upgrade the gateway first. With either
   older pin, the gateway can roll out without loading the Boxxy service token. Populate the
   referenced items in both `cloud` and `cloud-deploy` before enabling their references. Expect the
   [infrastructure preview](./prod-apply.md#preview-a-change-before-merging) to include the gateway
   service-token Secret with no version warning.
2. Before you let Boxxy spawn work with a changed daemon grant, worker profile or relay,
   [switch the host](./host-switches.md#prepare-and-switch). Expect the daemon to allow
   `service:boxxy` on `geoffcloud` and offer the worker profile.
3. Enable impd before deploying Boxxy so the stack can read impd's trust document. Apply the worker
   token to Boxxy and the broker in the same release. If you rotate the token, keep the broker
   binding because rebinding drops existing grants. Expect `atc-cloud` to be able to grant `boxxy`
   and the broker binding to include signed identity.
4. Once both rollouts are ready, run a test item. A reachable daemon can start a worker even if the
   worker cannot report back. Expect the worker to start on `geoffcloud` and Boxxy to accept its
   attempt report. If the worker cannot report, check the broker grant, relay and worker listener
   before retrying the item.

### Add a repository

1. Give the read-only clone token access before applying the spawn list or starting the daemon after
   host recovery. If the host token lacks access, the private clone fails at session start.

   ```sh
   ATC_GIT_CLONE_CHECK_REPO='<owner>/<repo>' bun scripts/install-atc-git-clone-token.ts
   ```

   Expect the installer to confirm read access from the host.

2. If the installer changed the token file while the daemon was running, get approval for a restart.
   Expect the restarted daemon to read the replacement. If the daemon is stopped for host recovery,
   start it after the installer succeeds.
3. Before applying the repository change, extend the installations of any GitHub Apps that Boxxy
   uses for that repository. Expect a test item to start in the requested checkout after the apply.

## Enable GitHub and review

1. Before enabling review, ask the owner to grant both the Boxxy and noslop GitHub Apps access to
   the affected repositories. Boxxy needs App access to read pull request changes and post the
   review check. Expect the App references to resolve in both deploy vaults.
2. Apply the broker grant for `boxxy-github-token` before dispatching a review recipe. If the review
   profile changed, [switch the host](./host-switches.md#prepare-and-switch). Expect `atc-cloud` to
   be able to grant the token and the daemon to offer `boxxy-review` with the `github-review`
   profile.
3. If Boxxy is running, pause the runner before you
   [apply the GitHub and review config](./prod-apply.md#preview-a-change-before-merging). Check that
   the active recipe selects `boxxy-review` because the wrong agent can stall reviews. Confirm the
   stack requires an agent scoped to review. Resume the runner if you paused it, then run a test
   review. Expect the noslop App to post a test review check on the current pull request head.

## Connect Pepys

1. Before enabling `boxxy.pepys`, deploy Pepys with the Boxxy ingest route. Use the signing item
   Boxxy will use because a signing mismatch blocks queued facts. Expect the ingest and query
   services to be ready.
2. Set the environment whose deploys count toward stage times, then
   [apply the Boxxy change](./prod-apply.md#preview-a-change-before-merging). Advance a test item
   and run `boxxy times <item>`. Expect `behind.facts` to be zero once Boxxy drains the item's
   queue. If facts are still queued after a partial rollout, fix signing or ingest before retrying.
   See [Boxxy facts](../architecture/data/event-ingest-and-queries.md#boxxy-facts).

## Reach the owner listener

1. Bind the forward to loopback because Boxxy accepts calls to the owner listener without a token.

   ```sh
   ssh -L 127.0.0.1:8090:localhost:8090 root@geoffcloud k3s kubectl -n boxxy port-forward svc/boxxy 8090
   ```

   Expect SSH to keep the forward open. Set `BOXXY_URL=http://127.0.0.1:8090` in the terminal that
   runs Boxxy. Expect `boxxy status` to return the runner state.

## Set up the owner's passkey and MCP client

1. Get the owner's review of the tunnel, DNS and Access changes before
   [answering the held apply](./prod-apply.md#answer-a-held-run). A public route or Access change
   can expose the listener or block sign-in. Expect OAuth discovery at the public origin and `401`
   on an unauthenticated request to `/mcp`.
2. Run `boxxy auth enroll` through the owner listener. Give the link only to the owner because it
   allows passkey registration. Have the owner open the link, complete Cloudflare Access sign-in and
   save the passkey. Expect enrollment to succeed in the owner's browser.
3. Register the client's exact callback with
   `boxxy auth clients add <client_name> --redirect-uri <redirect_uri>`. Give the client the
   returned ID and public `/mcp` URL. Have the owner sign in with their passkey in the browser.
   Confirm the client can call an owner tool at `/mcp`.

## Send notices to the owner

1. Have the owner grant `service:boxxy-notices` only `local` on the owner's PC because the notice
   principal can send messages to any target you grant. Have the owner restart that daemon. Expect
   the destination session and its sub-sessions to run on `local`.
2. Use a separate notice token because the gateway can reject the token file if you reuse a service
   token. Provision the notice token in both deploy vaults before applying. Expect the gateway to
   load the message-only client and Boxxy to use the same token.
3. Get the owner's approval because registering a destination replaces the previous one. Find the
   intended session through the gateway's `atc_sessions_list`. Run
   `boxxy notices register <gateway_id>` through the owner listener. Expect `boxxy notices show` to
   return the full gateway ID and the next hold notice to reach that session.

## Recover a stale rules checkout

1. When `BoxxyRulesStale` fires, check `boxxy status` through the owner listener because Boxxy can
   run older rules even while the pod is ready. If the active commit is unsafe to run, use
   `boxxy runner pause` and expect new attempts to stop. Check existing attempts separately.
2. Read the `rules-sync` container logs and fix the fetch failure. If fetching has stopped, restart
   the pod in an approved window because the restart interrupts Boxxy. Expect a successful sync and
   the alert to clear.
3. Compare the active commit in `boxxy status` with the intended commit even if the fetch succeeded.
   If they differ, check the runner's last rejection and the server logs. Fix the rules at the
   source and wait for the intended commit to load before resuming a runner you paused.

## Restore from a backup

1. Restoring replaces live databases and can bring back old work or public sign-in state. List
   snapshots with `args: ["ls"]` in a temporary copy of `deploy/boxxy/restore-job.yaml`. Expect the
   snapshot IDs in the job logs. Get the owner's approval for the chosen ID and the changes you will
   lose. If you need a fallback, take a one-off backup from `cronjob/boxxy-backup` and record its
   snapshot ID when the Job reaches `Complete`.
2. Pause deploys because a deploy can start Boxxy during recovery. Pause manual backups. Record the
   backup CronJob's suspension setting, then suspend the CronJob. Scale `statefulset/boxxy` to zero.
   Check that `boxxy-0` is gone and that every other job using its claim has finished.
3. The restore can replace one database before failing on another. Set `SNAPSHOT` to the approved ID
   in a restore copy of the manifest and submit it through
   `bun run ops:host -- 'k3s kubectl create -f -'` on stdin. Expect the Job to reach `Complete`. On
   failure or timeout, keep Boxxy stopped and check the Job status and logs. Once the failed Job has
   stopped, fix the cause and rerun the whole restore from the same snapshot. Get approval before
   restoring a different snapshot.
4. Before scaling back to one replica, reconcile surviving atc sessions and pull requests with the
   recovery point. Keep Boxxy stopped until the owner agrees that the restored work can run. Boxxy
   can dispatch on startup if the restored runner was active. Expect the owner listener to show the
   recovered state. Verify the notice destination and, if you restored the sign-in database, have
   the owner verify sign-in. Restore the CronJob's previous suspension setting and resume deploys
   after these checks.
