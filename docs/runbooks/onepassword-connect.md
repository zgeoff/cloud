# 1Password Connect for imps

Set up 1Password Connect when you bring up the cluster, or rotate its credentials on a running
cluster. If an imp cannot read a vault item, test Connect from a pod, from the host and from an imp
with the `op-connect` grant. See
[guest traffic and bridge relays](../architecture/network/traffic.md#guest-traffic-and-bridge-relays)
for the request path.

## Set up Connect

1. In [1Password](https://www.1password.dev/connect/get-started), set up `imp-connect` for the
   `imp` vault. Use the server's credentials file for Connect. Issue a read-only token for
   `imp-connect` scoped to that vault. The broker uses the token from impd's `op-connect` secret.
2. Store the file as `onepassword-connect-credentials/1password-credentials.json` in `cloud`. Store
   the token as `onepassword-connect-token/credential`. Copy both items to `cloud-deploy` with the
   same item and field names.
3. Check whether impd holds `op-connect`.

   ```sh
   ssh root@geoffcloud podman exec imp-host impz secret ls < /dev/null
   ```

   If the secret is missing, add it before you apply because Pulumi imports `op-connect` by name.

   ```bash
   (
     set -o pipefail
     op read --no-newline op://cloud/onepassword-connect-token/credential |
       ssh root@geoffcloud podman exec -i imp-host impz secret add op-connect \
         --kind static --hosts op-connect.imp.internal --header authorization \
         --scheme bearer --upstream http://10.88.0.1:18081
   )
   ```

   List the secrets again. Expect `op-connect` with upstream `http://10.88.0.1:18081`.

4. Follow [Apply by hand](./prod-apply.md#apply-by-hand). On the first apply, expect Pulumi to
   deploy Connect and adopt the impd secret.
5. To let a test imp read the `imp` vault, run `impz grant <imp_name> op-connect` in `imp-host`.
   [Check access from that imp](#check-from-a-granted-imp).

## Rotate credentials

1. To rotate the token,
   [issue a read-only replacement](https://www.1password.dev/connect/manage-connect#manage-access-tokens)
   for the `imp` vault. If you change servers while rotating the credentials file, use a token
   issued for the replacement server.
2. Replace each changed value in both vaults. Use `cloud` when you apply by hand. The production
   workflow reads from `cloud-deploy` and can restore an old value you leave there.
3. Follow [Apply by hand](./prod-apply.md#apply-by-hand). Expect the drift check and preview to show
   the intended rotation. A token update preserves grants when the binding stays the same. A file
   update replaces the Kubernetes Secret and rolls the Deployment.
4. [Check from a granted imp](#check-from-a-granted-imp). After the read succeeds, retire the old
   credentials in 1Password.

## Check the NetworkPolicy

Run these steps on `geoffcloud` as root.

1. Confirm the policy exists.

   ```sh
   k3s kubectl -n onepassword get networkpolicy onepassword-connect
   ```

   Expect one policy named `onepassword-connect`.

2. Call the Service from a pod on the pod network.

   ```sh
   k3s kubectl -n default run connect-netpol-probe --rm -i --restart=Never \
     --image=curlimages/curl:8.11.1 -- curl -sS -m 5 http://10.43.82.198:8000/heartbeat
   ```

   Expect curl to fail to connect or time out. If you get a pod startup or image pull error, the
   check is incomplete.

3. Call the Connect heartbeat endpoint from the host.

   ```sh
   curl -sS -m 5 -o /dev/null -w '%{http_code}\n' http://10.43.82.198:8000/heartbeat
   ```

   Expect `200`. If the check fails, inspect the Connect pods and Service in the `onepassword`
   namespace. Confirm that the Service uses `10.43.82.198`.

## Check from a granted imp

1. From an imp with the `op-connect` grant, read a known field in the `imp` vault.

   ```sh
   OP_CONNECT_HOST=https://op-connect.imp.internal OP_CONNECT_TOKEN=broker-placeholder \
     op read 'op://imp/<item>/<field>' > /dev/null
   ```

   Expect exit status `0`.

2. If the read fails, run the host check first. If the host gets `200` and the broker returns `502`,
   check `systemctl status onepassword-connect-relay.socket` on the host. If Connect denies the
   read, use `impz grants <imp_name>` in `imp-host` to check for `op-connect`. Confirm in 1Password
   that the server and token both have access to the vault. [Rotate the token](#rotate-credentials)
   if it is invalid.
