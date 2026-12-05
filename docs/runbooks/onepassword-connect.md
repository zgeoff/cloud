# 1Password Connect for imps

A Connect server in k3s lets a granted imp read vault items with `op read`, through imp's credential
broker. It has no public route. Use this runbook to set the path up, rotate its secrets, or find why
an imp's `op read` fails. For how the path works, read
[1Password Connect](../architecture/workloads/onepassword-connect.md).

## The path

A granted imp sends HTTPS to `op-connect.imp.internal`. The broker in imp-host swaps the placeholder
bearer for the real token and forwards to `http://10.88.0.1:18081`. There the host's
`onepassword-connect-relay` socket starts `systemd-socket-proxyd`, which dials the Service's
ClusterIP, `10.43.82.198:8000`, whose target is Connect's API on 8080.

## What holds what

| Where                                                 | Holds                                                                           |
| ----------------------------------------------------- | ------------------------------------------------------------------------------- |
| vault `cloud`, item `onepassword-connect-credentials` | the Connect server `imp-connect`'s credentials file (JSON)                      |
| vault `cloud`, item `onepassword-connect-token`       | the read-only Connect token `imp-agents-ro` (vault `imp`)                       |
| vault `imp`                                           | the items imps read; only `imp-connect` and its token reach it                  |
| the Connect Secret in k3s                             | the credentials file, which Pulumi reads through `.env`'s reference to the item |
| impd, static secret `op-connect`                      | the token, with `op-connect.imp.internal` as its only host, set by Pulumi       |

## The token in impd

The Pulumi program declares the secret `op-connect` from the item `onepassword-connect-token`, with
the upstream on the Connect relay
([imp on the host](../architecture/host/imp.md#secrets-and-tokens-in-pulumi)). Check that impd holds
it with `impz secret ls`, and apply: the apply writes the token's value from the item. An apply
fails at the import of a secret that impd lacks, which is a recovery that
[Add a declared secret by hand](../architecture/host/imp.md#add-a-declared-secret-by-hand) covers.

## Rotate

- To rotate the token, mint a new one in 1Password, update the item `onepassword-connect-token` and
  its copy in `cloud-deploy`, and [apply by hand](./workflows.md#apply-by-hand) from `main`. impd
  keeps the secret's grants.
- To rotate the credentials file, update the item `onepassword-connect-credentials`, then run
  `bun run ops:up`. Pulumi replaces the Secret, and the Deployment rolls the pod.

## Check from a granted imp

```sh
OP_CONNECT_HOST=https://op-connect.imp.internal OP_CONNECT_TOKEN=imp-broker-placeholder \
  op read op://imp/<item>/<field>
```

The broker swaps the placeholder for the real token on the way out.

## Check the NetworkPolicy

Run these on the host (`ssh root@geoffcloud`). None of them takes a secret.

1. Check that k3s's policy controller programs the host's rules:

   ```bash
   nft list ruleset | grep -cE 'chain KUBE-(ROUTER-FORWARD|POD-FW-)'
   ```

   Expect: a count above 0.

2. Check that the policy exists:

   ```bash
   k3s kubectl -n onepassword get networkpolicy onepassword-connect
   ```

3. Call the Service from a pod in another namespace:

   ```bash
   k3s kubectl -n default run connect-netpol-probe --rm -i --restart=Never \
     --image=curlimages/curl:8.11.1 -- curl -sS -m 5 http://10.43.82.198:8000/heartbeat
   ```

   Expect: curl fails with `Failed to connect` or `timed out`, and the pod exits non-zero.

4. Call the Service from the host, the address the relay dials from:

   ```bash
   curl -sS -m 5 -o /dev/null -w '%{http_code}\n' http://10.43.82.198:8000/heartbeat
   ```

   Expect: `200`. Then read an item from a granted imp, as in
   [Check from a granted imp](#check-from-a-granted-imp).

## Failures

| Symptom             | Cause                                                     | Fix                                                                                                                                                            |
| ------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 502 from the broker | the relay or Connect is down                              | on the host: `systemctl status onepassword-connect-relay.socket`; check the Service's ClusterIP is still `10.43.82.198`; `k3s kubectl -n onepassword get pods` |
| 403 from Connect    | the request is a write, and the token is read-only        | none; writes are out of scope                                                                                                                                  |
| 401 from Connect    | the token is missing a grant on the vault, or it is wrong | in 1Password, give `imp-connect` and its token access to the `imp` vault; re-add the token                                                                     |
