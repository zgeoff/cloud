# Switch geoffcloud from imp 5 on Docker to imp 6 on Podman

Follow this runbook once, to move geoffcloud from imp 5.0.0 to imp 6.0.2, and to move it back if the
move fails.

imp 6.0.0 runs imp-host under rootful Podman instead of Docker, and its NixOS module no longer
enables Docker. The host switch that brings imp 6 to geoffcloud therefore stops the Docker
container, removes Docker and `imp-docker-proxy` from the host, and starts imp-host on Podman's
default network. That network's bridge, `podman0`, replaces `docker0` for the Connect relay and the
preview model route listener. imp-host's CPU weight moves with it, from Docker's `imp.slice` to
`machine.slice`, where rootful Podman puts each container. impd's data on `tank/imp` stays as it is,
and imp 6.0.2 adds no database migration to 5.0.0, so a rollback keeps the database.

## Before the switch

Outside the host, the cluster is set for Podman: the egress-deny NetworkPolicy blocks pod traffic to
Podman's subnet instead of Docker's, and nixie's imp config holds the host's address on `podman0`.
Until the switch, inet cloud_host on the host still drops pod traffic to Docker's subnet, so no pod
reaches imp-host on `docker0` in between.

Check each of these before you start:

- The nixie that runs in the cluster accepts impd 6. The switch script reads the impd majors that
  the running nixie release's imp adapter accepts, and refuses the switch when 6 is not among them
  ([Switch the host](./workflows.md#switch-the-host)). nixie 0.49.2 accepts impd 6.
- A green push or scheduled `Main` run on `main` covers the merge commit. A dispatched run covers
  nothing: when none covers it, follow
  [Check the host before a switch](./workflows.md#check-the-host-before-a-switch).
- No `Main` run is in progress, and the last one on the merge commit passed.
- The owner approved the window. Every awake imp sleeps for the switch, and each wakes on its next
  request.

## Switch

1. Copy impd's database on the old host:

   ```bash
   bash scripts/copy-impd-db.sh imp-5.0.0-pre-6.0.2
   ```

   Expect the `COPY-INFO` lines, with `integrity ok`, `impVersion 5.0.0` and an `image` line for
   `imp-host:5.0.0`.

2. Stop every atc session on the `geoffcloud` daemon: call `atc_session_stop` with each running
   session's ID.

   atc wakes the imp of a session that wants to run, so an imp whose session still runs does not
   stay asleep. Expect each session stopped.

3. Sleep every awake imp, one at a time, while imp-host still runs under Docker:

   ```bash
   ssh root@geoffcloud 'docker exec imp-host impz ls --json' < /dev/null \
     | jq -r '.[] | select(.state == "running") | .name' \
     | while read -r name; do ssh root@geoffcloud docker exec imp-host impz sleep "$name" < /dev/null && echo "$name asleep"; done
   ```

   Expect one `<name> asleep` line for each awake imp. If a sleep fails, stop here: the host still
   runs imp 5.0.0, and nothing has changed.

4. Switch the host from a clean checkout of `main` at the merge commit:

   ```bash
   bun run ops:switch-host
   ```

   Expect the first line `== checked by <run url>`, then nixie ready, then exit 1 from the artifact
   check, which needs impd 8.21.0 or later, so the script leaves `deployed/host` where it was. Step
   10 moves it. The script holds a switch whose activation would restart k3s; pass
   `--allow-k3s-restart` only in a k3s window that the owner approved.

5. Check that imp-host runs under Podman and Docker is gone:

   ```bash
   ssh root@geoffcloud 'podman inspect imp-host --format "{{.Config.Image}}"; systemctl is-active docker.service imp-docker-proxy.service' < /dev/null
   ```

   Expect `ghcr.io/zgeoff/imp-host@sha256:<digest>`, with the digest that `services.imp.image` pins,
   then `inactive` twice.

6. Check impd and its imps:

   ```bash
   ssh root@geoffcloud podman exec imp-host impz info < /dev/null
   ssh root@geoffcloud podman exec imp-host impz ls < /dev/null
   ```

   Expect `version 6.0.2`, a `boot status` line, and every imp from before the switch, asleep. imp
   6.0.2 keeps imp 5.0.0's Firecracker, so each sleeping imp restores its memory when it wakes.
   Expect `https://imps.geoff.cloud/health` to return 200 from the tailnet, the host name of imp
   6.0.2.

7. Wake one imp and run a command in it:

   ```bash
   ssh root@geoffcloud podman exec imp-host impz exec <imp_name> -- uname -a < /dev/null
   ```

   Expect the imp's kernel line. The exec wakes the imp first.

8. Point the broker's two upstream secrets at `podman0`, as
   [Rebind the upstream secrets](#rebind-the-upstream-secrets) describes.

9. Check the listeners on `podman0` from inside imp-host:

   ```bash
   ssh root@geoffcloud podman exec imp-host curl -sS -m 5 -o /dev/null -w '%{http_code}\n' http://10.88.0.1:18081/heartbeat < /dev/null
   ssh root@geoffcloud 'systemctl is-active preview-image.service preview.service' < /dev/null
   ```

   Expect `200` from 1Password Connect through the relay, then `active` twice. Then run each check
   in [Check after the switch](#check-after-the-switch).

10. Run `bash scripts/check-hugetlb-pool.sh geoffcloud`, then move `deployed/host` with
    `git push --force origin <switched commit>:refs/tags/deployed/host`. Move nothing else by hand.

## Check after the switch

Each check runs a part of cloud that reaches imp-host through Podman, and none of them changes an
imp that existed before the switch. Run them in order from a repo checkout on a tailnet device that
reaches `root@geoffcloud` over SSH. A failure in any of them is a reason to
[roll back](#roll-back-to-imp-500).

1. Check that nixie reports every part ready:

   ```bash
   bash scripts/check-nixie-ready.sh root@geoffcloud
   ```

   Expect a line that starts `== nixie ready:` and exit 0.

2. Boot a preview, as [Check a preview live](./preview.md#check-a-preview-live) describes in its
   first two steps. Expect the app with its invented data. A preview that boots but answers no model
   call means the rebind of `preview-model-counted` did not take.

3. Spawn a session on the `geoffcloud` target and adopt it, as
   [Run the smoke](./atc-gateway-smoke.md#run-the-smoke) describes. Expect `smoke-ok` in the
   transcript and the smoke imp gone after the forget. A spawn that cannot read `op-connect` means
   its grant from [Rebind the upstream secrets](#rebind-the-upstream-secrets) is missing.

4. Take a copy of impd's database under imp 6.0.2, and check that the restore tool is on the host:

   ```bash
   bash scripts/copy-impd-db.sh imp-6.0.2-post-switch
   ssh root@geoffcloud restore-impd-db < /dev/null
   ```

   Expect `COPY-INFO` with `integrity ok`, `impVersion 6.0.2` and an `image` line for
   `imp-host:6.0.2`, then an error that ends
   `usage: restore-impd-db /root/imp-db-backups/<copy> <generation>`. Do not run a restore: it is
   one-way and needs the owner's approval. The restore rehearsal in the `nixos-checks` job restores
   a copy into imp 6.0.2 under Podman.

5. Check the atc daemon's impd token through the credential installer, from a machine where `op`
   reads the `cloud` vault:

   ```bash
   bun scripts/install-atc-gateway-credentials.ts
   ```

   Expect the line
   `skip: both exist, atc-cloud has the expected limits, and the file authenticates as it` under
   `== 3/3`. That path runs `check-atc-imp-token.sh` through `podman exec`. The installer runs
   `mint-atc-imp-token.sh` only when both the `atc-cloud` token and its host file are gone, as
   [Lost disk](./lost-disk.md) describes, so do not remove them to test the mint.

6. Check the Connect relay from a granted imp, as
   [Check from a granted imp](./onepassword-connect.md#check-from-a-granted-imp) describes. Expect
   the field's value. Step 9 of the switch has checked the relay itself from imp-host.

7. Run the agent image build and read its result:

   ```bash
   ssh root@geoffcloud 'systemctl start agent-image-build.service; journalctl -u agent-image-build --since -30min | grep agent-image-build:' < /dev/null
   ```

   Expect `agent-image-build: agent-<short sha> <digest> check passed`, or
   `agent-image-build: impd holds <image>, built from <sha>; nothing to build` when impd holds the
   newest build. The unit asks impd through `podman exec` on both paths.

## Roll back to imp 5.0.0

Roll back when imp-host does not come up under Podman, or when a post-switch check fails and no fix
can wait. The previous generation brings back Docker, `imp-docker-proxy` and imp-host's Docker unit.
Docker's image store in `/var/lib/docker` survives the switch's removal of Docker and still holds
the 5.0.0 image, so the rollback pulls nothing.

**CAUTION:** The rollback stops imp-host, and the stop sleeps every awake imp within its stop
timeout. An imp that does not sleep in time loses its memory, not its disk. Stop the atc sessions
and sleep the awake imps first, as steps 2 and 3 of the switch do, with `podman` in place of
`docker`.

Before step 1, take impd's secrets and tokens out of the Pulumi program while impd still runs the
newer imp. impd 5.0.0 lacks the API that the program's impd provider calls, so any preview or apply
that reads them against 5.0.0 fails. In a pull request, set `geoff-cloud:impd` to `'false'` in
`infra/Pulumi.prod.yaml`. While it is `'false'`, the program fails at load whenever stack config
`pepys` or `boxxy` deploys, because it cannot read impd's keys for them, so every apply fails until
impd is back on. Rolling back with a working apply therefore needs the pull request to unset `pepys`
and `boxxy` too, which removes both workloads until the next apply that sets them again. Their
volumes use `local-path-retain`, so their data stays on the host. Get the owner's approval first.
Without it, skip this step and apply nothing until impd runs the newer imp again. The guard holds
its run, because the plan deletes each `impz` resource. Read the plan, expect the `impz` deletes,
and the pepys and boxxy deletes when the pull request unsets them, and apply it as
[Answer a held run](./prod-apply.md#answer-a-held-run) says. Each secret and token stays in impd,
because the program declares them with `retainOnDelete`.

1. List the system generations, and find the one before the switch's, which runs imp 5.0.0:

   ```bash
   ssh root@geoffcloud nix-env -p /nix/var/nix/profiles/system --list-generations < /dev/null
   ```

   Expect the switch's generation last, marked `(current)`.

2. Activate that generation:

   ```bash
   ssh root@geoffcloud 'nix-env -p /nix/var/nix/profiles/system --switch-generation <generation> && systemd-run --collect --wait --pipe --quiet --service-type=exec --unit=rollback-geoffcloud /nix/var/nix/profiles/system-<generation>-link/bin/switch-to-configuration switch' < /dev/null
   ```

   Expect exit 0. The activation runs in its own unit, so a dropped SSH session does not stop it.
   `nixos-rebuild switch --rollback` fails on the host, which has no `nixos-config` to evaluate.

3. Check that imp-host runs under Docker on the 5.0.0 image:

   ```bash
   ssh root@geoffcloud 'docker inspect imp-host --format "{{.Config.Image}}"; docker exec imp-host impz info' < /dev/null
   ```

   Expect `ghcr.io/zgeoff/imp-host:5.0.0@sha256:dd9f3ec3…` and `version 5.0.0`.

4. Point the four upstream secrets back at `docker0` by hand. First record which imps hold each
   secret, the methods and paths of their grants, and each token's grantable list, as step 1 of
   [Rebind the upstream secrets](#rebind-the-upstream-secrets) does, with `docker` in place of
   `podman`. Then rebind each secret with its value on stdin:

   ```bash
   op read op://cloud/onepassword-connect-token/credential | ssh root@geoffcloud docker exec -i imp-host \
     impz secret add op-connect --kind custom --hosts op-connect.imp.internal --header authorization \
     --scheme bearer --upstream http://172.17.0.1:18081 --replace --rebind
   op read op://cloud/nixie-model-credential/credential | ssh root@geoffcloud docker exec -i imp-host \
     impz secret add preview-model-counted --kind custom --hosts api.anthropic.com --header authorization \
     --scheme bearer --upstream http://172.17.0.1:18082 --replace --rebind
   op read op://cloud/pepys-telemetry/credential | ssh root@geoffcloud docker exec -i imp-host \
     impz secret add pepys-telemetry --kind custom --hosts pepys.imp.internal --header authorization \
     --scheme bearer --upstream http://172.17.0.1:18083 --identity --replace --rebind
   op read op://cloud/boxxy-worker-token/credential | ssh root@geoffcloud docker exec -i imp-host \
     impz secret add boxxy --kind custom --hosts boxxy.imp.internal --header authorization \
     --scheme bearer --upstream http://172.17.0.1:18084 --identity --replace --rebind
   ```

   Then set the grantable list of each token from the record again, `atc-cloud` and `preview`
   included, and grant each secret again as steps 3 and 4 of that section do.

5. Revert the bump's pull request on `main` with a pull request of its own. The `release` job then
   applies the egress-deny NetworkPolicy and nixie's imp config for `docker0` again, and the next
   host switch from `main` keeps imp 5.0.0.

impd's database needs no restore, because imp 6.0.2 ran no migration on it. If the rolled-back impd
still fails on its database, restore the copy from step 1 of the switch with the 5.0.0 generation's
own `restore-impd-db`, as [the restore runbook](./restore-geoff-cloud.md#2-roll-impds-database-back)
describes, once the rollback has run. imp 6's `restore-impd-db` refuses a generation that runs
imp-host under Docker.

## Rebind the upstream secrets

impd's database keeps secrets whose upstream is a listener on imp-host's bridge. These steps cover
four of them: `op-connect` sends to the Connect relay, `preview-model-counted` to the preview model
route listener, and `boxxy` and `pepys-telemetry` to listeners on the same bridge. The bridge's
address is part of each secret's binding, so a move between `docker0` and `podman0` needs a rebind.
The Pulumi program declares the four secrets with `podman.bridgeAddress` in
[`constants.json`](../../packages/topology/constants.json), so the apply of a change to that address
rebinds all four ([guest grants](../architecture/network/identity-and-credentials.md#guest-grants)). A
rebind revokes the secret from every imp and gives it a new generation. The apply names the new
generation in the lists of `atc-cloud` and `preview`, and every other grant and token needs the
secret named again.

1. Before the apply, record which imps hold each secret, and each token's grantable list:

   ```bash
   ssh root@geoffcloud podman exec imp-host impz secret ls < /dev/null
   ssh root@geoffcloud podman exec imp-host impz token ls < /dev/null
   ```

   Expect `op-connect`, `preview-model-counted`, `boxxy` and `pepys-telemetry` with their old
   upstream and the imps they are granted to. For each of those imps, record the methods and paths
   of its grants with `impz grants <imp_name> --filters`.

2. Let the `release` job apply the change of the address. Expect its plan to update `op-connect`,
   `preview-model-counted`, `boxxy`, `pepys-telemetry`, `atc-cloud` and `preview`, because the four
   secrets' upstreams sit on the same bridge.

3. Set the grantable list of each other token from step 1 that names any of the four secrets again:

   ```bash
   ssh root@geoffcloud podman exec imp-host impz token set <token_name> --grantable '<grantable_list>' < /dev/null
   ```

4. Grant `op-connect`, `boxxy` and `pepys-telemetry` again to each imp that step 1 listed for it,
   with `impz grant <imp_name> <secret_name>`, and pass `--methods` and `--paths` as step 1 recorded
   them. A grant without them lets the imp send the secret on every request to the secret's hosts.
   Remove each preview imp that held `preview-model-counted`, with `impz rm <imp_name>`: its next
   boot takes the grant itself.

5. Check the bindings:

   ```bash
   ssh root@geoffcloud podman exec imp-host impz secret ls < /dev/null
   ```

   Expect `op-connect.imp.internal -> http://10.88.0.1:18081`,
   `api.anthropic.com -> http://10.88.0.1:18082`, `pepys.imp.internal -> http://10.88.0.1:18083` and
   `boxxy.imp.internal -> http://10.88.0.1:18084`, with the imps from step 4.
