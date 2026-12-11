# Verify Pepys telemetry

Trace a Claude or Codex session on `geoffcloud` from its broker grant and host relay to a model
request in Pepys. If the query is empty, check the session and sender before changing credentials.
To send telemetry from a machine outside impz, set up forwarder trust for that machine. See
[Agent telemetry](../architecture/data/event-ingest-and-queries.md#agent-telemetry) for how Pepys
receives logs and makes them available to queries.

## Trace a session to Pepys

1. Pick a session that completed a model turn on the `geoffcloud` target. For a fresh session, use
   the spawn and turn checks in [the gateway smoke test](./atc-gateway-smoke.md#run-the-smoke). Keep
   the imp running until you finish the broker check. Record `id`, `host.name` and `host.id` from
   `atc_sessions_list`. Use `host.issuer` when present. The issuer for the cloud imp host is
   `geoffcloud`.

2. Check the broker grant and relay on the host.

   ```sh
   ssh root@geoffcloud podman exec imp-host impz secret ls < /dev/null
   ssh root@geoffcloud systemctl is-active pepys-ingest-relay.socket
   ```

   Under `IMPS`, expect the session's imp name on the `pepys-telemetry` row. Atc asks impd to grant
   access. The broker keeps the bearer token on the host and adds it to exports. Under `HOSTS`,
   expect `pepys.imp.internal` to point to `http://10.88.0.1:18083` with `(identity)`. Expect
   `active` from the socket check. See
   [Guest traffic and bridge relays](../architecture/network/traffic.md#guest-traffic-and-bridge-relays)
   for the path from the broker to ingest.

3. Query Pepys from the tailnet. For a gateway ID of the form `<daemon>.<incarnation>.<session_id>`,
   use the final component as `<session_id>`. Use `host.id` as `<imp_id>`. If `host.id` is absent,
   look up the imp by name with `impz ls --json` inside `imp-host`. If the API's tailnet route is
   off, [start a port-forward](./pepys-api.md#reach-rpc-while-the-tailnet-route-is-off) and use
   `http://localhost:8081` in the query URL.

   ```sh
   curl --fail-with-body -sS -H 'content-type: application/json' \
     -d '{"json":{"session":"telemetry:session:<session_id>","issuer":"geoffcloud","subject":"<imp_id>"}}' \
     https://pepys-api.geoff.cloud/rpc/telemetry_session_model_requests
   ```

   Look under `json.requests` for model requests, oldest first. If you see a row, Pepys recorded
   and processed a model request from that session and imp. If you started a smoke session,
   [clean it up](./atc-gateway-smoke.md#run-the-smoke) after you finish the check.

## Diagnose an empty query

1. Check the query values against the session you recorded. Prefix the daemon's session ID with
   `telemetry:session:`. Use the imp host's issuer and the imp's ID for the sender. Pepys returns
   `{"json":{"requests":[]}}` if a value is wrong or telemetry is missing. If the turn just
   finished, give the exporter time to send the telemetry and the Pepys consumer time to process
   it. Then repeat the query with the same values.

2. If the relay unit is missing, [switch the host](./workflows.md#switch-the-host) to the reviewed
   configuration that defines the relay. If the grant or binding check failed, check the atc
   daemon's grantable list.

   ```sh
   ssh root@geoffcloud podman exec imp-host impz token ls < /dev/null
   ```

   Expect `atc-cloud` to list `pepys-telemetry` under `GRANTABLE`. If the secret is missing, restore
   the secret in impd from its vault item with the binding in `infra/impd/`. Pulumi imports the
   secret by name. If the list or binding differs from the declared configuration,
   [apply by hand](./workflows.md#apply-by-hand) to restore that configuration. If you rebind the
   secret, you lose existing grants. After restoring the configuration, start a fresh session and
   check its grant.

3. Check ingest's logs for the time of the export.

   ```sh
   ssh root@geoffcloud k3s kubectl -n pepys logs deployment/pepys-ingest --since=10m
   ```

   Look for `the source telemetry dropped log records`. Check how many records Pepys dropped for
   each reason. If the client reports `401`, check that the broker binding includes `(identity)` and
   that `impIdentityAudience` under `geoff-cloud:pepys` in `infra/Pulumi.prod.yaml` matches the
   binding's host. If you rotated impd's signing keys, follow
   [the credential rotation procedure](./workflows.md#rotate-a-credential) to refresh ingest's trust.
   If the two copies of the bearer token might differ,
   [rotate the ingest token](#rotate-the-ingest-token) and verify with a fresh session.

## Rotate the ingest token

1. Put the same new value in the 1Password item `pepys-telemetry` in both `cloud` and `cloud-deploy`
   so that the manual apply and the production workflow use the same token.
2. [Apply by hand](./workflows.md#apply-by-hand). Expect Pulumi to update impd's secret and roll out
   ingest with the replacement Kubernetes Secret.
3. Check the ingest rollout.

   ```sh
   ssh root@geoffcloud k3s kubectl -n pepys rollout status deployment/pepys-ingest --timeout=300s
   ```

   Expect a successful rollout. [Trace a fresh session](#trace-a-session-to-pepys) to verify the
   broker and ingest agree on the token.

## Add a forwarder

Add a forwarder only if you trust its user to write telemetry under the machine's issuer. Any
process running as that user can read the signing key and use it from a tailnet device.

1. On the machine, install the forwarder as the user who will run it. Match the audience and
   hostname in the `forwarder` settings of `geoff-cloud:pepys` in `infra/Pulumi.prod.yaml`. Use a
   distinct issuer for the machine, such as `studio-linux`.

   ```sh
   bun add --global --exact '@pepys/source-telemetry@<pepys_release>'
   pepys-telemetry-forwarder install --issuer studio-linux --audience pepys.forwarder.internal \
     --ingest-url https://pepys-forwarder.geoff.cloud > studio-linux.json
   ```

   Use the package version pinned in `deploy/pepys/package.json`. Expect a systemd user unit and a
   public trust document. Keep the private key on the machine.

2. Add the public document as `deploy/pepys/forwarder-issuers/studio-linux.json` and
   [deploy the trust change](#deploy-a-forwarder-trust-change).
3. Load and start the unit on the machine.

   ```sh
   systemctl --user daemon-reload
   systemctl --user enable --now pepys-telemetry-forwarder.service
   systemctl --user is-active pepys-telemetry-forwarder.service
   ```

   Expect `active`. Point the agent's OTLP HTTP JSON log exporter at the local forwarder. Use
   `http://127.0.0.1:4318` with the default settings. Then
   [check the routes and delivery](#check-the-forwarder).

### Deploy a forwarder trust change

1. Run the trust validation tests.

   ```sh
   bun test infra/cluster/collect-pepys-forwarder-trust-failures.test.ts
   ```

   Expect the tests to pass. [Preview the change](./development.md#first-preview) to validate the
   trust documents against impd's current keys. If you change only the trust documents, expect
   Pulumi to replace the forwarder trust ConfigMap and roll out ingest.

2. Merge the pull request and check the [production apply](./prod-apply.md). After the apply
   succeeds, run the [ingest rollout check](#rotate-the-ingest-token). Expect ingest to run with the
   new trust documents.

### Check the forwarder

1. Check the forwarder and imp routes from the tailnet.

   ```sh
   curl -sS -o /dev/null -w '%{http_code}\n' -X POST https://pepys-forwarder.geoff.cloud/forwarded/v1/logs
   curl -sS -o /dev/null -w '%{http_code}\n' -X POST https://pepys-forwarder.geoff.cloud/v1/logs
   ```

   Expect `401` on the forwarder route and `404` on the imp route.

2. Open `http://127.0.0.1:4318/health` on the machine and record the `failed` count. Run a model turn
   and check health again. Expect `send` to be `sending` and `failed` to stay at the recorded count.
   If sending stops or the `failed` count rises, check `journalctl --user -u pepys-telemetry-forwarder`
   and the ingest logs for the time of the test.
3. Run the [session query](#trace-a-session-to-pepys). Use the exported session ID in
   `telemetry:session:<session_id>`. Use the forwarder's issuer and the machine ID printed during
   installation. Expect a model request under `json.requests` for that sender.

## Rotate or remove a forwarder's key

1. To rotate the key, stop the user service. Move the identity directory aside. Use the path in
   `PEPYS_FORWARDER_IDENTITY_DIR` if set, or `~/.config/pepys-telemetry-forwarder` by default.
   Repeat the [install step](#add-a-forwarder) with the same issuer. Expect a new public key and
   machine ID.
2. To rotate the key, replace the issuer's trust document. To revoke trust, remove the document.
   Open a pull request with the change and [deploy it](#deploy-a-forwarder-trust-change). After the
   rollout, ingest refuses exports signed by the old key. You can still query existing records with
   their original sender IDs.
3. If you rotated the key, reload the user units and start the service again.
   [Check the forwarder](#check-the-forwarder) with its new machine ID.
