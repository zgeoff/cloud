# Set up or rotate 1Password Connect for imps

Seed impd before the first Connect apply. When you rotate credentials, verify that an imp with the
grant can read the vault before you retire the old token or server. If the read fails, compare the
pod and host probes before investigating the guest. See
[guest traffic and bridge relays](../architecture/network/traffic.md#guest-traffic-and-bridge-relays).

## Set up or rotate

1. Before you change either vault, follow
   [the manual apply procedure](./prod-apply.md#apply-by-hand) through the baseline drift check.
   Expect zero drift on a running stack. Keep merges and other applies paused until the guest read
   succeeds so a release cannot pick up a partial rotation.

2. For setup or server replacement, have the owner
   [create a Connect server](https://www.1password.dev/connect/get-started) for `imp`. Name it
   `imp-connect` on first setup. Have the owner issue a read-only token scoped to `imp` for the
   server you will deploy or keep running. A token issued for another server will fail. Expect a
   token paired with that server's `1password-credentials.json`.

3. Keep the previous pair in 1Password for recovery. Use the references in `.env` to store each
   changed value in `cloud-deploy`, the only vault that holds them. Before applying, check that the
   token and credentials file are a matching pair. If a write fails, restore the previous pair
   before resuming releases.

4. If `impz secrets list` in `imp-host` does not show `op-connect`, seed the secret before Pulumi
   imports it. Send the token over SSH stdin because SSH arguments appear in the host journal.

   ```bash
   (
     set -o pipefail
     op read --no-newline op://cloud-deploy/onepassword-connect-token/credential |
       ssh root@geoffcloud-ovh podman exec -i imp-host impz secrets add op-connect \
         --kind static --hosts op-connect.imp.internal --header authorization \
         --scheme bearer --upstream http://10.88.0.1:18081
   )
   ```

   Expect `impz secrets list` to show the binding from the command. If you cannot add the secret,
   list secrets before retrying. Investigate any mismatch before applying.

5. Resume [the manual apply procedure](./prod-apply.md#apply-by-hand) at the refreshed preview.
   Expect adoption on setup or credential updates on rotation. Stop if the binding changes because
   that can revoke grants. If the apply or guest read fails, keep the old pair valid. Preview
   against live state before retrying because a partial apply can leave the server and token
   mismatched. To roll back a rotation, restore the old values in `cloud-deploy`. Reconcile partial
   changes through the manual apply procedure. If you already replaced the home server's copy of the
   token, repeat step 7 with the old value. Then repeat the guest read on both servers.

6. Use an imp that has the `op-connect` grant. If you need a test imp, get the owner's approval
   before running `impz grants add <imp_name> op-connect` in `imp-host` because the grant gives the
   imp read access to the vault. Expect [the guest read](#check-access) to exit with status `0`.

7. When you rotate the token, replace the home server's copy too, because Pulumi manages only
   geoffcloud-ovh's impd. Run the `op-connect` command in
   [Set up its atc daemon](./home-server.md#set-up-its-atc-daemon) with `--replace`. Expect
   [the guest read](#check-access) to exit with status `0` in a session on the home server.

8. Revoking a token cannot be undone. After you verify a guest read during rotation, get the owner's
   approval to
   [revoke the old token](https://www.1password.dev/connect/manage-connect#revoke-a-token) and
   retire the old server if you replaced it. Expect the old credential to be unusable and the guest
   read to still succeed.

## Check access

After an apply, start with the guest read to verify access. When you diagnose a failure, run the pod
and host probes as root on `geoffcloud-ovh`.

1. Confirm that the `onepassword-connect` NetworkPolicy exists in the `onepassword` namespace. Probe
   the Service from a pod. If the image pull fails, you still need to test the policy.

   ```sh
   k3s kubectl -n default run connect-netpol-probe --rm -i --restart=Never \
     --image=curlimages/curl:8.11.1 -- curl -sS -m 5 http://10.43.82.198:8000/heartbeat
   ```

   Expect curl to fail to connect or time out after the pod starts. If the pod gets an HTTP
   response, check the policy. Use the host probe to rule out a Service outage.

2. Probe the same Service from the host because a Service outage can look like a working policy from
   the pod.

   ```sh
   curl -sS -m 5 -o /dev/null -w '%{http_code}\n' http://10.43.82.198:8000/heartbeat
   ```

   Expect HTTP `200`. Otherwise check the Service address, endpoints and Connect pod readiness
   before investigating the relay or grant.

3. From an imp with the `op-connect` grant, read a known field without printing its value. A
   heartbeat can pass with an invalid token.

   ```sh
   OP_CONNECT_HOST=https://op-connect.imp.internal OP_CONNECT_TOKEN=broker-placeholder \
     op read 'op://imp/<item>/<field>' > /dev/null
   ```

   Expect exit status `0`. If the host gets `200` and the broker returns `502`, check
   `systemctl status onepassword-connect-relay.socket` on the server that runs the imp. For an imp
   on the home server, also check `onepassword-connect-home-relay.socket` on `geoffcloud-ovh`, and
   the home server's grant to port 18086 in
   [the tailnet policy](../../infra/tailnet/tailnet-policy.ts). If access is denied, use
   `impz grants list <imp_name>` in `imp-host` to check the grant and its scope. If the grant covers
   the read, have the owner check that the token is valid for the running server and that the token
   and server both have access to `imp`.
