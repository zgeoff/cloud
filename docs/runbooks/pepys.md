# Operate Pepys

Pepys is the event log: a host replays facts into consumers, an API serves queries and the workflow
status feed, and an ingest service takes telemetry and Boxxy facts into it.

After you change Pepys API access, check the affected routes. Trace a model turn when telemetry is
missing and after each release. Import the Garage backup key before the first backup and after
Garage loses its metadata. After restoring the log, verify replay before reopening ingest. See
[event ingest and queries](../architecture/data/event-ingest-and-queries.md) and
[backup and recovery](../architecture/data/backup-and-recovery.md#pepys-event-objects).

## Change and check API access

1. Tailnet callers can use the private route for typed queries without a Pepys credential. Get the
   owner's approval for the proposed exposure. Before enabling the public route through
   `apiHostname`, confirm the gateway's Access owner email. Before enabling the private route
   through `tailnetHostname`, [deploy Nixie](./nixie.md#deploy-or-upgrade) and check the exposure
   registry. Run `bun run ops:preview` on the proposed stack change. Expect only the intended
   changes to exposure.
2. If you remove the tailnet route, callers using that hostname lose access. The release applies the
   DNS and tunnel changes with no hold once the approved PR merges.
   [Read the run](./prod-apply.md#read-a-run). Expect the intended routes to change. If the apply
   stops partway, review a refreshed plan before retrying.
3. If the public route is enabled, send an unauthenticated `POST /mcp` to `pepys.geoff.cloud` from
   outside the tailnet. Run the query below against the same hostname. Expect `401` for `/mcp` and
   `404` for the query.
4. If the private route is enabled, check that its hostname resolves to the host's tailnet IPv4
   address from the tailnet. Expect the query below to return HTTP `200` and an empty
   `json.requests` array. If public MCP is enabled, expect `POST /mcp` on the private hostname to
   return `403`.

   ```sh
   curl -sS -w '\n%{http_code}\n' -H 'content-type: application/json' \
     -d '{"json":{"session":"telemetry:session:route-probe","issuer":"route-probe","subject":"route-probe"}}' \
     https://pepys-api.geoff.cloud/rpc/telemetry_session_model_requests
   ```

5. If you removed the private route, check for the `pepys-api-tailnet` Ingress in Kubernetes. Expect
   `NotFound`. If either hostname serves an unexpected path, stop sign-in and review the route
   change with the owner.

## Sign the owner in to Pepys from Claude Code

1. Check the public route first. Run `pepys-api passkeys` in the `api` container of `pepys-host-0`
   in namespace `pepys`. Expect the owner's passkey, or an empty list on first setup.
2. Anyone with the enrolment token can attempt enrolment. If the owner has no passkey, wait until
   the owner is ready and run `pepys-api passkeys enroll` in the same container. Keep the token out
   of logs and chat. Have the owner open `https://pepys.geoff.cloud/enroll`, enter any Cloudflare
   Access email PIN, and enrol with the token. If the token expires, issue a fresh one. Expect the
   passkey to appear in the list.
3. Pick a free localhost callback port. Register `http://localhost:<port>/callback` with
   `pepys-api clients add`. Use that port and the returned client ID in Claude Code. Expect `/mcp`
   in Claude Code to offer sign-in to Pepys.
4. Have the owner finish any Cloudflare Access prompt, use their Pepys passkey and approve the
   grant. Expect Claude Code to list the Pepys tools.

## Trace a model turn

1. Pick a completed turn from a session with telemetry enabled on `geoffcloud-ovh` or the home
   server. Keep the imp running for the broker check. From `atc_sessions_list`, record the final
   component of the gateway session ID, the imp name, `host.id` and `host.issuer`. The final
   component is the daemon session ID. Use `host.id` and `host.issuer` for the sender identity. If
   the imp ID is missing, look it up by name with `impz list` in `imp-host`. Use `geoffcloud` when
   the cloud imp host omits the issuer.
2. Repeat the [typed query](#change-and-check-api-access) with
   `telemetry:session:<daemon_session_id>`, the issuer, and the imp ID as `subject`. If the tailnet
   API route is off, forward `svc/pepys-host` port `8081` over SSH to localhost and query the
   forwarded port. Expect the turn's request under `json.requests`. If the result is empty, recheck
   the query inputs and allow the exporter and consumer to catch up before querying again.
3. On the host, check `impz secrets list --human` inside `imp-host` and
   `systemctl is-active pepys-ingest-relay.socket`. Expect the imp on the `pepys-telemetry` row, the
   broker binding marked `(identity)` and an active socket. If the grant is missing, check
   `atc-cloud`, or `atc-home` on the home server, in `impz tokens list --human` for
   `pepys-telemetry` under `GRANTABLE`. If the socket is missing,
   [switch the host](./host-switches.md#prepare-and-switch) to the reviewed configuration that
   defines the socket. For a session on the home server, [switch that server](./home-server.md)
   instead.
4. Rebinding the secret drops its existing grants. If the grantable list or binding differs from the
   declared configuration, restore what differs with the
   [manual apply procedure](./prod-apply.md#apply-by-hand). The apply covers only geoffcloud-ovh, so
   on the home server follow [Set up its atc daemon](./home-server.md#set-up-its-atc-daemon). Expect
   a fresh session to receive the grant.
5. Check ingest logs for the export time. Expect no dropped records for the test turn. If ingest
   logs `the source telemetry dropped log records`, act on the reason in the log before changing
   credentials. For a `401`, match the broker host to `impIdentityAudience`. If impd's signing keys
   changed, [apply by hand](./prod-apply.md#apply-by-hand) to refresh ingest trust, or
   [replace the host's trust file](#trust-an-imp-host) for another host.
6. If the broker and ingest tokens differ, exports can fail. Put the replacement in
   `pepys-telemetry` in `cloud-deploy`. [Apply by hand](./prod-apply.md#apply-by-hand) after the
   item holds it, and add the secret on the home server again with `--replace`, as
   [Set up its atc daemon](./home-server.md#set-up-its-atc-daemon) shows. Expect ingest to roll out
   and a fresh session's model request to appear.

## Trust an imp host

Ingest refuses the logs of an imp host whose signing keys it doesn't trust. The apply reads
`geoffcloud-ovh`'s keys from its impd. For any other host, keep a file in
`deploy/pepys/imp-issuers/`, named after the host's issuer.

1. On the host, print its public keys with `podman exec imp-host impz identity jwks`. Put the output
   in the host's file, and land it through a PR. Expect the apply to roll out ingest.
2. Follow [Trace a model turn](#trace-a-model-turn) for a session on that host, using the host's
   issuer. Expect to find the session's model request.

## Set up a telemetry forwarder

1. Any process running as the forwarder's user can sign exports. Trust only a user who can speak for
   the machine's issuer. As that user, install `@pepys/telemetry-forwarder` at the deployment's
   `@pepys/source-telemetry` version. Run `pepys-telemetry-forwarder install` with a distinct issuer
   and the stack's forwarder audience and URL. Expect the public trust document and machine ID. Keep
   the signing key on the machine.
2. Put the public document in `deploy/pepys/forwarder-issuers/`. Run `bun run ops:preview` against
   the live impd trust before merging. Expect the preview to accept the issuer and plan an ingest
   rollout. Wait for [the production apply](./prod-apply.md#read-a-run) and for
   `deployment/pepys-ingest` to finish rolling out before you start sending.
3. From the tailnet, send unauthenticated POST requests to the forwarder hostname. Expect `401` at
   `/forwarded/v1/logs` and `404` at `/v1/logs`.
4. Reload the user units and start the forwarder service. Record the `failed` count from the local
   `/health` endpoint before you send a model turn through the forwarder. Expect `send` to report
   `sending` and `failed` to stay at the count you recorded. Query with the exported session ID,
   forwarder issuer and machine ID. Expect the model request. If sending stops or failures rise,
   compare the user service journal with ingest logs for the same turn.
5. Rotating the key changes the machine ID. Stop the service and set aside the old identity
   directory while you install a new key under the same issuer. Replace the trust document when you
   rotate the key. To revoke trust, remove the trust document. Repeat the preview and rollout before
   starting the sender with the new key. Expect ingest to refuse the old key. Use the original
   sender ID for older records.

## Roll out a release

1. Let the release check open the bump. It moves the host release, its checksum, the `@pepys/*`
   packages and `deploy/pepys/bun.lock` together. Merge it yourself when it is one of the
   [bumps that wait for a review](../architecture/deployment/release-pins.md#pull-requests-and-merge-checks).
2. If the release check fails because the release-age gate refuses a third-party package, exclude
   that package in `deploy/pepys/bunfig.toml` on a branch of your own. Run
   `bun scripts/release/run-release-pin.ts pepys <version>`, then `bun run check:pepys-deployment`.
   Expect a passing check.
3. When the two image pins arrive separately, roll out Pepys first. On a Pepys image older than
   0.5.0 the new Boxxy server leaves the sink disabled. Boxxy stops forwarding after a refusal. When
   both pins land together, Pulumi waits for the Pepys ingest deployment before updating the Boxxy
   server.
4. After the release PR merges, check the published digest from its `Main` push run against the
   image pin PR. If publishing or pinning fails, fix the cause and rerun failed jobs on that push.
   After the image pin PR merges and the
   [production apply finishes](./prod-apply.md#the-images-an-apply-ships), check the running pods.
   Expect the host, API and ingest containers to use that digest.
5. Read the `host` container's startup log because a pod can report ready before replay. Expect
   every consumer to report `swapped` or `no swap, the version is current`. If the host restarts
   with fact log errors, check `deployment/pepys-s2` before retrying.
   [Trace a fresh model turn](#trace-a-model-turn) and expect its request in the query. The host
   replays its facts to rebuild a consumer whose version changed, so queries on that consumer can
   wait a few minutes.
6. Check the workflow status feed. The deployment names `github_workflow_status` in `feeds`, and no
   other consumer. `/rpc` checks no credential, so name a feed only for a reader that may see every
   column of its tables. From the tailnet, request the feed on the private hostname with
   `curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://pepys-api.geoff.cloud/rpc/feeds/github_workflow_status`.
   Expect `307` and the path of the consumer's current stream. A `503` means the consumer has no
   current version yet: wait for the replay. Request the same path on the public hostname, and
   expect `404`. A live read stays open for up to 5 minutes and sends a byte every 15 seconds.
   Traefik, which carries the private route, sets no write timeout and the live read is never idle,
   so the route does not cut it; the reader connects again from its offset when it ends. The boxxy
   server reads the feed through the `pepys-host` Service inside the cluster, with no proxy between.
   The feed answers `307` even when the GitHub App sends no `workflow_run` events, so also compare
   the repos in the newest facts of `facts.github.workflow_run` with `BOXXY_REPOS`. When the stream
   is empty or a repo is missing, turn on the "Workflow run" event of the GitHub App and install it
   on that repo.

## Retire a consumer

Use Pepys 0.5.3 or later. First deploy a manifest without the consumer. If a replacement needs any
of its tables, deploy the replacement separately after retirement. Otherwise the whole host stops at
startup because two consumers claim a table. If this happens, revert the image pin through a pull
request, then deploy without either consumer.

Wait for the previous pod to stop and check that no other process is using the consumer. Leave the
new host running for the other consumers. Replace `harbour_vessel` with the unlisted consumer's
name.

1. Release the tables and keep the databases for rollback. Expect `retired`.

   ```sh
   bun run ops:host -- 'k3s kubectl -n pepys exec pepys-host-0 -c host -- /usr/local/bin/pepys-host retire harbour_vessel'
   ```

2. Check the host log and run a query against a remaining consumer. If you need rollback, release
   any conflicting tables and redeploy the original build before purging. Match its version hash to
   reuse the kept database. A new hash starts a full replay.
3. Once the owner approves permanent removal of these derived versions, expect `purged` and a count
   from the following command. You keep the source facts and backups. A rollback that lists a purged
   hash stops the whole host at startup. If that happens, deploy without that consumer, then use a
   new build to replay its facts.

   ```sh
   bun run ops:host -- 'k3s kubectl -n pepys exec pepys-host-0 -c host -- /usr/local/bin/pepys-host purge harbour_vessel'
   ```

If interrupted, repeat the same command. If the host refuses an active or listed consumer, check the
deployed manifest and stop any remaining users of that consumer before retrying. For unfinished
builds, follow
[Pepys retirement recovery](https://github.com/zgeoff/pepys/blob/v0.5.3/docs/architecture/consumers/versions.md#retire-a-consumer).

## Import the Garage backup key

1. If Garage lost the log, suspend `cronjob/pepys-backup` and
   [restore the log](#restore-the-event-log) before you import the key. A backup of an empty bucket
   moves the whole live copy in R2 to `deleted/`.
2. Before the first backup or after Garage loses its metadata, make sure `pepys-garage-backup`
   exists in `cloud-deploy`. If the vault lacks the item on first setup, create one Garage-format
   key pair there. If the item differs from the key the deployed job uses, identify that key before
   importing.
3. The host logs SSH command arguments. Send the secret to Garage over stdin with tracing off.
   Import the key as `pepys-backup` using `/garage json-api ImportKey -` through `kubectl exec -i`
   in `pepys-garage-0`. Pass `accessKeyId`, `secretAccessKey` and `name` in the JSON body. Filter
   the response to the key name before it reaches the terminal. Expect Garage to confirm the import.
   If Garage reports `KeyAlreadyExists`, confirm the active key has the expected ID and name before
   continuing.
4. Grant the key read access to each bucket in the backup configuration. Expect only `R` for that
   key in each bucket's grants. On first setup or after a key change,
   [apply the backup configuration](./prod-apply.md) with the backup inputs available. Manual
   applies and the release workflow both read `cloud-deploy`. Expect the deployed CronJob to use the
   imported key.

## Check a backup

1. A backup makes the live copy in R2 match Garage. What Garage no longer holds, or holds with other
   contents, moves to `deleted/`, where R2 deletes it after 30 days. An empty bucket moves the whole
   live copy there. Check that Garage holds the intended log and that no other backup job is
   running. Start a Job from `cronjob/pepys-backup` in the `pepys` namespace. Expect Kubernetes to
   create the Job.
2. Check the job status and logs. Expect `Complete` and one `copied <bucket>` line per configured
   bucket. If Garage denies access, verify that the deployed job uses the imported key and that each
   bucket grants read access. Retry the job once the key and grants agree.

## Stop the expiry of replaced backups

R2 keeps the lifecycle rules of the backup bucket after Pulumi stops declaring them, because the
provider's delete calls nothing. A revert that only removes the resource leaves R2 deleting what
sits under `deleted/`, and nothing brings a deleted object back.

1. In `infra/edge/build-pepys-backup-lifecycle.ts`, remove the `expire-deleted` rule and keep the
   multipart abort rule. Merge that change while the resource is still declared. Expect the
   `release` job of the `Main` run to update the rules, and R2 to keep every object under
   `deleted/`.
2. If you are removing the backup lifecycle resource or the whole feature, do it in a later change.

## Restore the event log

1. Restoring an older log can lose later events, and the R2 copy can contain objects from different
   times. Get the owner's approval for the source, outage and data you will replace. Pick a known
   event to verify after replay. Include permanent deletion of any restored `facts.boxxy.work` and
   `facts.boxxy.runner` streams in that approval. Leave the R2 copy intact. R2 deletes each object
   under `deleted/` 30 days after it moved there. A backup that ran after Garage lost data moved
   what Garage lost to `deleted/`.
2. Pause deploys because a deploy can restart a writer during restore. If `cronjob/pepys-backup`
   exists, suspend it. Wait for any active backup to finish. Scale `deployment/pepys-ingest` to zero
   and wait for its pods to exit. Scale `statefulset/pepys-host` and `deployment/pepys-s2` to zero.
   Expect those pods to be gone and Garage to remain available.
3. Start with empty destination buckets because copying into a populated bucket can leave objects
   from two histories. From a workstation, forward `svc/pepys-garage` over SSH to localhost. Give
   the recovery client read access to R2 and read and write access to the target buckets. For each
   bucket, run `rclone copy` from `<r2_bucket>/<bucket>` into the Garage bucket of the same name.
   Never copy from the root of the R2 bucket, which also holds `deleted/`. Run
   `rclone check --download` on the same paths and expect no differences. If s2-lite ran on an
   emptied bucket and a backup followed, files of the new log can sit in the live copy under the
   names of old ones. In that case, list what the live copy held before Garage was emptied, with
   that time as `<lost>`, such as `2026-01-02T04:00:00Z`:

   ```sh
   rclone lsf -R --files-only --use-server-modtime --min-age <lost> r2:<r2_bucket>/<bucket> >kept.txt
   ```

   If the listing fails, run it again before you copy. An empty `kept.txt` passes the check. Add
   `--files-from kept.txt` to the copy and the check. That leaves out what backups uploaded after
   that time, and keeps the old files that they had not moved. If this step is interrupted, keep the
   workloads stopped and retry from the same source. If unexpected objects remain, stop and get
   approval for a clean target before proceeding.

4. Add back what backups moved to `deleted/`. s2-lite removes old files while a backup copies, so
   the live copy can name a file that the same backup moved away. Each backup that moved something
   has a folder under `deleted/<bucket>/`, named for its start time. Write both times below in the
   form of a folder name, such as `20260101T040000Z`:
   - For `<since>`, take a time a day before the start of the last backup that ran while Garage
     still held the whole log.
   - For `<lost_folder>`, take the time Garage was emptied. If no backup ran on an emptied bucket,
     use `9`, which sorts after every folder.

   With `r2` and `garage` as your two remotes:

   ```sh
   folders=r2:<r2_bucket>/deleted/<bucket>
   rclone lsf --dirs-only "$folders" >folders.txt && wc -l folders.txt
   ```

   Expect a count of the folders. If the listing fails, run it again, and copy nothing until it
   succeeds. Then copy the folders in order:

   ```sh
   {
     awk -v lost=<lost_folder> '$0 >= lost' folders.txt | sort
     awk -v since=<since> -v lost=<lost_folder> '$0 >= since && $0 < lost' folders.txt | sort -r
   } >order.txt
   while read -r run; do
     rclone copy "$folders/$run" garage:<bucket> --ignore-existing </dev/null &&
       echo "copied $run" || { echo "failed on $run" >&2; break; }
   done <order.txt
   ```

   Expect one `copied` line per folder in `order.txt`, and no `failed on` line.

   `--ignore-existing` keeps every file that Garage already holds, so the order decides which copy
   of a file wins. The folders from after the loss go first, oldest first, because they hold the old
   files that those backups moved. The earlier folders follow, newest first. s2-lite opens the
   newest manifest, so the extra files that this adds go unread. If a copy fails, run the second
   block again.

5. Start s2-lite and keep the host, ingest and backups stopped. An older backup can restore deleted
   streams. On the host, run
   `k3s kubectl -n pepys port-forward --address 127.0.0.1 svc/pepys-s2 18080:8080`.

   After forwarding starts, run these checks in another shell on the same host. Record the tails of
   the first three streams. Stop on any unexpected error, including a missing active stream. For the
   last two, skip deletion if you see `stream_not_found`. While deletion is pending, repeat the
   checks without sending another delete.

   ```sh
   streams=http://127.0.0.1:18080/v1/streams
   basin='s2-basin: pepys-facts'
   for name in attempt item version work runner; do
     echo "facts.boxxy.$name"
     curl -sS -H "$basin" "$streams/facts.boxxy.$name/records/tail"
     echo
   done
   ```

   Run only the approved line for each retired stream that returned a tail, even if it was empty.

   ```sh
   curl -fsS -X DELETE -H "$basin" "$streams/facts.boxxy.work"
   curl -fsS -X DELETE -H "$basin" "$streams/facts.boxxy.runner"
   ```

   Repeat the tail checks. Proceed only when both retired names return `stream_not_found` and all
   three active tails match your record. Stop the port forward with Ctrl+C.

6. Start the Pepys host with an empty derived store. If you reuse the old query store, you can get
   old rows without replaying the restored log. Keep the old store until you verify recovery. Expect
   the consumers to finish replay and the known event to appear through a typed query. If replay or
   the query fails, keep ingest and backups paused while you check s2-lite and the host logs.
7. After replay passes, restart ingest and trace a fresh turn. Expect its model request to appear.
   If the OAuth volume was lost,
   [sign clients in again](#sign-the-owner-in-to-pepys-from-claude-code).
   [Import the backup key](#import-the-garage-backup-key) if Garage lost it.
   [Check a backup](#check-a-backup) before resuming the schedule. Expect a completed Job and a
   resumed CronJob before you resume deploys.
