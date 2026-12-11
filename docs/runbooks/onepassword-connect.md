# Set up or rotate 1Password Connect for imps

Seed impd before the first Connect apply. When rotating credentials, prove a vault read from a
granted imp before retiring the old token or server. If the read fails, compare the pod and host
probes before investigating the guest. See
[guest traffic and bridge relays](../architecture/network/traffic.md#guest-traffic-and-bridge-relays).

## Set up or rotate

1. A release can pick up a partial rotation. Start
   [the manual apply procedure](./prod-apply.md#apply-by-hand) through the baseline drift check
   before changing either vault. Keep merges and other applies paused until the guest read succeeds.
   Expect zero drift on a running stack.

2. A token issued for another server will fail. For setup or server replacement, have the owner
   [create a Connect server](https://www.1password.dev/connect/get-started) for `imp`. Name it
   `imp-connect` on first setup. Have the owner issue a read-only token scoped to `imp` for the
   server you will deploy or keep running. Expect a token paired with that server's
   `1password-credentials.json`.

3. A stale copy in `cloud-deploy` can undo a manual rotation. Keep the previous pair in 1Password
   for recovery. Store each changed value in both `cloud` and `cloud-deploy` using the references in
   `.env`. Expect both vaults to match before applying. If a write fails, finish staging or restore
   the previous pair before resuming releases.

4. Putting a token in an SSH argument exposes it in the host journal. If `op-connect` is absent from
   `impz secret ls` in `imp-host`, seed it over SSH stdin before Pulumi imports it.

   ```bash
   (
     set -o pipefail
     op read --no-newline op://cloud/onepassword-connect-token/credential |
       ssh root@geoffcloud podman exec -i imp-host impz secret add op-connect \
         --kind static --hosts op-connect.imp.internal --header authorization \
         --scheme bearer --upstream http://10.88.0.1:18081
   )
   ```

   Expect `impz secret ls --json` to show the binding from the command. If adding the secret fails,
   list secrets before retrying. Investigate any mismatch before applying.

5. A binding change can revoke grants. Resume
   [the manual apply procedure](./prod-apply.md#apply-by-hand) at the refreshed preview. Expect
   adoption on setup or credential updates on rotation. Stop if the binding changes. A partial apply
   can leave the server and token mismatched. If the apply or guest read fails, keep the old pair
   valid and preview against live state before retrying. To roll back a rotation, restore the old
   values in both vaults, reconcile partial changes through the manual apply procedure, and repeat
   the guest read.

6. Use an imp that has the `op-connect` grant. Granting `op-connect` lets the imp read the vault. If
   you need a test imp, get the owner's approval before running `impz grant <imp_name> op-connect`
   in `imp-host`. Expect [the guest read](#check-access) to exit with status `0`.

7. Revoking a token cannot be undone. After a successful guest read on rotation, get the owner's
   approval to
   [revoke the old token](https://www.1password.dev/connect/manage-connect#revoke-a-token) and
   retire the old server if replaced. Expect the old credential to be unusable and the guest read to
   still succeed.

## Check access

Run the pod and host probes as root on `geoffcloud` when diagnosing a failure. After an apply, start
with the guest read to prove access.

1. An image pull failure leaves the policy untested. Confirm the `onepassword-connect` NetworkPolicy
   exists in the `onepassword` namespace. Probe the Service from a pod.

   ```sh
   k3s kubectl -n default run connect-netpol-probe --rm -i --restart=Never \
     --image=curlimages/curl:8.11.1 -- curl -sS -m 5 http://10.43.82.198:8000/heartbeat
   ```

   Expect curl to fail to connect or time out after the pod starts. If the pod gets an HTTP
   response, check the policy. Use the host probe to rule out a Service outage.

2. A Service outage can look like a working policy from the pod. Probe the same Service from the
   host.

   ```sh
   curl -sS -m 5 -o /dev/null -w '%{http_code}\n' http://10.43.82.198:8000/heartbeat
   ```

   Expect HTTP `200`. Otherwise check the Service address, endpoints and Connect pod readiness
   before investigating the relay or grant.

3. A heartbeat can pass with an invalid token. From an imp with the `op-connect` grant, read a known
   field without printing its value.

   ```sh
   OP_CONNECT_HOST=https://op-connect.imp.internal OP_CONNECT_TOKEN=broker-placeholder \
     op read 'op://imp/<item>/<field>' > /dev/null
   ```

   Expect exit status `0`. If the host gets `200` and the broker returns `502`, check
   `systemctl status onepassword-connect-relay.socket` on the host. If access is denied, use
   `impz grants <imp_name> --filters` in `imp-host` to check the grant and its scope. If the grant
   covers the read, have the owner check that the token is valid for the running server and that the
   token and server both have access to `imp`.
