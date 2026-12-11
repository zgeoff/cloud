# Identity and credentials

The owner, cloud services and imp guests prove who they are at different boundaries. The service that accepts a credential decides what its holder can do, so a tailnet connection or a successful browser sign-in still leaves the application's own checks in force. The credential broker in impd lets a guest use an upstream credential by adding it to an approved request outside the guest. A service that needs to tell guests apart checks a signed imp identity as well as any shared credential it requires.

A grant lets one imp use a named broker secret under that secret's rules. An audience names the service a signed token is meant for. A trust document tells a verifier which public keys belong to an issuer and when to stop trusting a retiring key.

See [Network traffic](./traffic.md) for how callers reach these checks and [Coding sessions](../compute/coding-sessions.md) for how atc starts a guest with its selected profiles.

## Credential issuers and stores

Tailscale issues tagged keys to enroll the host and imp-host as separate nodes. Their single-use keys serve enrollment, and the nodes keep their own identity state for subsequent connections. Pulumi syncs the reusable key for ephemeral imp nodes to 1Password, so that enrollment path can renew without replacing either long-lived node's identity.

The owner commits references to deployment credentials kept in 1Password. The deploy command resolves the references with `op run`, and Pulumi passes cluster workload secrets through Kubernetes Secrets. Nixie's SOPS-encrypted inputs travel with a separately supplied age key at deploy time, so the public checkout alone can't decrypt them. systemd reads the atc daemon's root-only source files from encrypted host storage and passes runtime copies to the daemon. Restart the daemon after changing a source credential so systemd stages a fresh copy. See [Host storage](../data/host-storage.md) for the mounts that make these copies available.

impd keeps broker secret values in private files and keeps their bindings and grants in its database. An upstream such as GitHub or ChatGPT issues its own credentials. impd can refresh an OAuth credential for a configured secret, so the guest can keep using the same grant across refreshes. The imp identity signing key belongs to impd. Pulumi reads the public trust document from impd and deploys it to Pepys and boxxy, so those services can verify signatures without holding the private key. Distribute the staged public key and its retirement information before the signer switches keys. Keep `IMP_IDENTITY_ISSUER` stable because services use the issuer and imp ID together to identify the sender.

## Owner and service access

Cloudflare Access checks the owner's email through a one-time PIN on the browser sign-in routes for the atc gateway, the Pepys API and boxxy's public endpoint. On browser sign-in routes, cloudflared checks the Access token against the application's audience. Protected machine routes rely on the application's own token checks, so an OAuth client can discover the service, exchange a code and call it without an Access browser session. impd handles the owner's passkey sign-in itself on its public MCP endpoint.

Headless MCP clients can use service credentials tied to the service's public MCP URL. Pepys and boxxy configure read-only clients by digest. impd also limits a service client by imp name patterns. The atc gateway gives its configured service clients different scopes, including a message-only credential for boxxy notices. The owner provisions a separate shared bearer for the gateway's hop to the atc daemon. The daemon checks the forwarded client against `principals`, so a valid gateway bearer gives an unlisted client no execution target.

k3s issues tokens for the `nixie-verify` service account, whose role permits specific workload reads and a GET through the Kubernetes Service proxy. The API server strips the Kubernetes bearer before proxying. Nixie still requires its own session token for protected API calls.

## Guest grants

```mermaid
flowchart LR
    Launcher["Guest launcher"] -->|Requests grant| Impd["impd"]
    Impd -->|Stores grant| Broker["Credential broker"]
    Guest["imp guest"] -->|Makes request| Broker
    Broker -->|Adds credential| Service["Receiving service"]
```

An atc auth profile selects a named impd secret and configures the guest client to use the broker. Before a broker-backed session starts, atc checks that its impd credential can make the requested grants. impd enforces the management scope, the imp name patterns and the permitted secrets of a restricted launcher, so atc, Nixie and the preview service can grant access within their assigned guests. Keep a private workspace clone on its separate host-side credential. The daemon uses it to clone on the host and sends it only to configured hosts.

The broker identifies the guest from its connection and checks the grant against the destination and any method or path filter before attaching the upstream credential. An ungranted public host can still receive an ordinary tunnel when the egress policy allows it. Keep the preview model route filter tied to the preview's imp name because the counting proxy uses that route to pick whose spend to count. See [Model spend](../compute/model-spend.md) for the proxy and its limits.

Keep the scope of a 1Password Connect grant in view when adding a vault item. The broker attaches the Connect bearer, and an authorized read returns the item's value to the guest. For example, a session can read its upload bearer this way and send it to the files API.

Rotate a secret's value under the same binding to preserve existing grants. Changing where or how the broker sends a credential changes that binding. Changing the binding with an explicit rebind drops the old grants, so a change to a broker upstream can interrupt guests even when the credential value stays the same.

## Proof at the receiving service

On credentialed requests, the broker strips guest-supplied identity headers. If the binding calls for identity, impd adds a short-lived signed `imp-identity` token for the host the guest requests. The verifier checks the signature, trusted issuer and key, intended audience and time bounds before it uses the signed imp ID. Pepys requires the telemetry bearer and this proof for guest logs. Its forwarder route uses signed proof with a separate audience and trust set, so forwarders can't claim a guest identity. Boxxy pairs its worker bearer with imp identity for session and hook calls, so holding the shared bearer alone cannot identify a worker.

Preview and Pepys verify GitHub's signature against the received body before trusting a delivery. Preview ignores forks and repositories outside its allowlist to protect any GitHub grant it installs. The files service uses a different boundary. Its API compares bearer digests to assign the owner or agent role, while a public download uses the file's unguessable link. Agents can look up and remove agent uploads, and get the same missing response for an owner's upload as for an unknown ID. See [Uploaded files](../data/uploaded-files.md) for the lifetime of a download link.
