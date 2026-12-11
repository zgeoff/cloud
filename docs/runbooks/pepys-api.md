# Operate the Pepys API

Use the public hostname for MCP and the tailnet hostname for typed queries. Enable the public route
before you register or revoke MCP clients. After changing a route, check what each enabled hostname
serves and verify that the public tunnel blocks typed queries. For the route and sign-in rules, see
[network traffic](../architecture/network/traffic.md#public-https) and
[identity and credentials](../architecture/network/identity-and-credentials.md#owner-and-service-access).

## Turn on the API's public route

1. In a pull request, set `apiHostname: pepys.geoff.cloud` under `geoff-cloud:pepys` in
   `infra/Pulumi.prod.yaml`. Check that the atc gateway's owner email is set for the Cloudflare
   Access policy.
2. Run `bun run ops:preview` from the repo root. Expect a DNS record, changes to the shared tunnel,
   an owner-only Cloudflare Access application, and an auth volume for Pepys. Expect the
   `pepys-host` StatefulSet to update in place. For credentials and setup, see
   [First preview](./development.md#first-preview).
3. Merge the pull request. Expect the `Main` run to hold the apply because the plan changes the
   tunnel and DNS.
   Get the owner's approval, compare the held plan with the preview, and
   [apply the held revision](./prod-apply.md#answer-a-held-run).
4. Send an unauthenticated request to MCP. Expect `401`.

   ```sh
   curl -sS -o /dev/null -w '%{http_code}\n' -X POST https://pepys.geoff.cloud/mcp
   ```

5. [Check that the public route blocks typed queries](#check-that-the-public-route-blocks-typed-queries).

## Sign a client in to the API

First [turn on the public route](#turn-on-the-apis-public-route). Pepys opens its OAuth database
on the volume Pulumi configures for the API container.

1. List the passkeys from the running API container. If the owner has a passkey, skip to step 4.

   ```sh
   ssh root@geoffcloud k3s kubectl -n pepys exec pepys-host-0 -c api -- /usr/local/bin/pepys-api passkeys
   ```

2. Create a one-time enrolment token. Keep it out of logs and chat.

   ```sh
   ssh root@geoffcloud k3s kubectl -n pepys exec pepys-host-0 -c api -- /usr/local/bin/pepys-api passkeys enroll
   ```

3. Ask the owner to open `https://pepys.geoff.cloud/enroll` within 15 minutes and enter the
   enrolment token. If Cloudflare Access asks for a PIN, have the owner sign in with their email and
   enter the PIN first. Repeat step 1. Expect the new passkey in the list.
4. Replace `8415` with a free callback port in the command below and in step 5. Register the client
   and save the client ID that Pepys prints.

   ```sh
   ssh root@geoffcloud k3s kubectl -n pepys exec pepys-host-0 -c api -- \
     /usr/local/bin/pepys-api clients add claude-code --redirect-uri http://localhost:8415/callback
   ```

5. Set `client_id` to the ID from step 4. Add the server in Claude Code with the same callback port.

   ```sh
   claude mcp add --transport http --client-id "$client_id" --callback-port 8415 pepys https://pepys.geoff.cloud/mcp
   ```

6. Open `/mcp` in Claude Code, select `pepys` and start authentication. Have the owner sign in with
   Cloudflare Access if prompted, then use the Pepys passkey and approve the grant. Expect Claude
   Code to connect and list the Pepys tools.

## End a client's access

Run the admin commands in the
[same API container you used to register the client](#sign-a-client-in-to-the-api).

1. To revoke one grant, list the grants with `pepys-api grants` in the API container. Set `grant_id`
   to the ID of the grant you want to revoke. Run the command below. Expect Pepys to confirm the
   revocation.

   ```sh
   ssh root@geoffcloud k3s kubectl -n pepys exec pepys-host-0 -c api -- \
     /usr/local/bin/pepys-api grants --revoke="$grant_id"
   ```

2. To prevent a client from signing in again, run `pepys-api clients` in the API container. Set
   `client_id` to the client's ID, then run the command below. Expect Pepys to remove the
   registration and revoke all grants for that client.

   ```sh
   ssh root@geoffcloud k3s kubectl -n pepys exec pepys-host-0 -c api -- \
     /usr/local/bin/pepys-api clients remove --id "$client_id"
   ```

## Add or remove a service client

[Turn on the public route](#turn-on-the-apis-public-route) before configuring a service client.

1. Keep the client's secret in its owner's 1Password vault. In a pull request, add its name and hex
   SHA-256 digest to `serviceClientDigests` under `geoff-cloud:pepys` in `infra/Pulumi.prod.yaml`.
   To revoke a client, remove its entry. If you remove the last client, remove
   `serviceClientDigests`.
2. Run `bun run ops:preview`. Expect a change to the `pepys-service-tokens` ConfigMap and an update
   to `pepys-host`. When you remove the last client, expect the preview to delete the ConfigMap.
3. Merge the pull request. Expect the apply to roll `pepys-host-0`. When the plan deletes the
   ConfigMap, get the owner's approval and
   [apply the held revision](./prod-apply.md#answer-a-held-run).
4. Check the StatefulSet rollout.

   ```sh
   ssh root@geoffcloud k3s kubectl -n pepys rollout status statefulset/pepys-host
   ```

5. On the client, request a token from `https://pepys.geoff.cloud/oauth2/token` with the
   `client_credentials` grant and scope `read`. Use HTTP Basic authentication with the ID
   `service:<client_name>` and the secret. For a client you added, expect an access token. Use the
   token to list the tools at `https://pepys.geoff.cloud/mcp`. For a client you removed, expect
   `invalid_client`. After removing the last service client, expect `unsupported_grant_type`.

## Turn on the API's tailnet route

[Deploy nixie](./nixie.md#deploy-or-upgrade) first. Tailnet members can run typed queries without a
Pepys credential. Get the owner's approval before applying the route.

1. In a pull request, set `tailnetHostname: pepys-api.geoff.cloud` under `geoff-cloud:pepys` in
   `infra/Pulumi.prod.yaml`. If the hostname is absent from `packages/topology/exposure.json`, add a
   `tailnet-hostname` entry and run `bun run docs:exposure` to update the reference table.
2. Run `bun run ops:preview`. Expect a certificate, an Ingress and a DNS record for the hostname,
   plus a change to the Pepys network policy. If the forwarder route is off, expect Traefik to start
   watching the `pepys` namespace.
3. Merge the pull request. Expect the `Main` run to hold the apply because the plan adds a DNS
   record. Compare the held plan with the preview and
   [apply the held revision](./prod-apply.md#answer-a-held-run).
4. [Check the tailnet route](#check-the-tailnet-route).

### Check the tailnet route

1. From a tailnet device, look up the API hostname and the tailnet IPv4 address of `geoffcloud`.
   Expect the addresses to match.

   ```sh
   getent ahostsv4 pepys-api.geoff.cloud
   tailscale ip -4 geoffcloud
   ```

2. Send a typed query for an invented session. Expect `{"json":{"requests":[]}}` and HTTP `200`.

   ```sh
   curl -sS -w '\n%{http_code}\n' -H 'content-type: application/json' \
     -d '{"json":{"session":"telemetry:session:route-check","issuer":"route-check","subject":"route-check"}}' \
     https://pepys-api.geoff.cloud/rpc/telemetry_session_model_requests
   ```

3. If the public route is on, send an MCP request to the tailnet hostname. Expect `403`.

   ```sh
   curl -sS -o /dev/null -w '%{http_code}\n' -X POST https://pepys-api.geoff.cloud/mcp
   ```

4. If the public route is on,
   [check that the public route blocks typed queries](#check-that-the-public-route-blocks-typed-queries).

### Check that the public route blocks typed queries

Send the typed query to the public hostname. Expect `404`.

```sh
curl -sS -o /dev/null -w '%{http_code}\n' -H 'content-type: application/json' \
  -d '{"json":{"session":"telemetry:session:route-check","issuer":"route-check","subject":"route-check"}}' \
  https://pepys.geoff.cloud/rpc/telemetry_session_model_requests
```

## Turn off the API's tailnet route

When you remove the route, clients that use the tailnet hostname lose access.

1. In a pull request, remove `tailnetHostname` from `geoff-cloud:pepys` in `infra/Pulumi.prod.yaml`.
   Keep the exposure registry entry for re-enabling the route.
2. Run `bun run ops:preview`. Expect the plan to remove the route's Ingress, DNS record and
   certificate.
3. Merge the pull request. Expect the `Main` run to hold the apply because the plan deletes
   resources. Get the owner's approval, compare the held plan with the preview, and
   [apply the held revision](./prod-apply.md#answer-a-held-run).
4. Check that Kubernetes reports `NotFound` for the Ingress.

   ```sh
   ssh root@geoffcloud k3s kubectl -n pepys get ingress pepys-api-tailnet
   ```

## Reach `/rpc` while the tailnet route is off

1. Start a port-forward and leave the terminal open. Expect kubectl to report forwarding on port
   `8081`.

   ```sh
   ssh -L 8081:localhost:8081 root@geoffcloud k3s kubectl -n pepys port-forward svc/pepys-host 8081
   ```

2. In a second terminal, run the [typed query check](#check-the-tailnet-route) with
   `http://localhost:8081` in place of `https://pepys-api.geoff.cloud`. Expect HTTP `200` and the
   response shown in that check.
