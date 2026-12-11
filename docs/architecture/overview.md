# geoff.cloud

One Onidel VM runs a single-node k3s cluster and the imp microVMs. Cluster services coordinate work,
and host processes start the guests and mediate their access to services. The owner reaches private
services over the tailnet. Cloudflare tunnels carry selected public requests to their origins. A
host network change can cut the cluster off from the daemon that starts guests.

The tailnet is the private Tailscale network. An imp is a Firecracker guest, and impd is the daemon
that manages its lifecycle. The broker adds credentials to granted outbound guest requests.

The atc gateway accepts calls that manage coding sessions. Nixie runs conversations and tasks, Boxxy
coordinates coding work, and Pepys turns events into records the owner can query.

## Request paths

```mermaid
flowchart LR
    GitHub --> Tunnel[Shared Cloudflare tunnel]
    Client[Public client] --> Tunnel
    Tunnel --> Ingest[Pepys ingest]
    Tunnel --> Files[File service]
    Tunnel --> API[Pepys API]
    Tunnel --> Preview[Preview webhook]
    Client --> Sidecars[Workload tunnels]
    Sidecars --> Gateway[atc gateway]
    Sidecars --> Boxxy[Boxxy public listener]
    Client --> HostTunnel[Host tunnel]
    HostTunnel --> MCP[impd public listener]
    Owner[Owner on the tailnet] --> Traefik
    Traefik --> Nixie
    Traefik --> API
    Traefik -->|Forwarder logs| Ingest
    Owner --> Link[Preview link]
    Link -->|Redirect to running guest| GuestProxy[impd guest proxy]
    GuestProxy --> App[Preview app]
```

Keep public reach separate from caller authority. Pulumi requires a public exposure entry for a
tunnel hostname. Cloudflare Access gates public browser sign-in for atc, Boxxy and Pepys. Those services
authorize public MCP calls at their origins, and impd handles its own OAuth. Keep Pepys `/rpc`
private because it has no credential check. The two webhook origins verify GitHub's signature. The
file API checks role tokens, and public file URLs let GitHub show uploads. See
[traffic](network/traffic.md) for the routes and
[identity and credentials](network/identity-and-credentials.md) for the caller checks.

## The host, cluster and guests

```mermaid
flowchart TB
    subgraph VM[Onidel VM]
        subgraph Cluster[k3s]
            Gateway[atc gateway]
            Nixie
            Boxxy
            Services[Cluster services]
        end
        subgraph Host[NixOS host services]
            ATC[atc daemon]
            Preview[Preview service]
            Models[Model gateway and preview counting proxies]
        end
        subgraph Podman[imp-host container]
            Impd[impd]
            Broker
            Guests[Firecracker guests]
        end
        Boxxy --> Gateway
        Gateway --> ATC
        ATC --> Impd
        Nixie -->|impd tailnet address| Impd
        Preview --> Impd
        Impd --> Guests
        Guests --> Broker
        Broker --> Models
        Podman -->|Host bridge relays| Services
    end
```

Keep the cluster and guest networks apart. The host drops forwarded traffic from pod interfaces to
the Podman subnet and from the imp bridge to cluster ranges. The broker reaches 1Password Connect,
Pepys ingest and the Boxxy worker Service through host relays. Update the shared topology and
exposure registry when changing a listener or relay, so the origin, caller and firewall agree on how
it is reached.
See [traffic](network/traffic.md) for the network boundaries and relay paths.

Pepys and Boxxy verify guest identity on their ingest and worker routes. Pulumi refuses to deploy
either without the trust document that carries impd's verification keys.

The atc daemon prepares the workspace for a [coding session](compute/coding-sessions.md). The
[mirror of public Git repositories](compute/git-clone-sources.md) offers a clone source only after
it finds the requested commit. A [preview](compute/preview-lifecycle.md) follows webhook head updates
for pull requests with a preview stack and boots or wakes through its tailnet link. impd reserves
[memory](compute/guest-memory.md) for Nixie sandboxes.
[Counted model routes](compute/model-spend.md) stop new calls once recorded spend reaches the limit.

## Live state and recovery

The host keeps k3s server state and local volumes on an encrypted ZFS volume. imp-host mounts a
separate encrypted dataset for impd state, guest disks and images. The host can boot for repair when
the datasets cannot mount, but services that require those mounts stay down. systemd blocks k3s
startup if its server CA certificate or SQLite datastore is missing.
See [host storage](data/host-storage.md).

The preview service keeps pull request heads and build status on the host, while the built apps live
on guest disks. Spend records stay on the host, so stopping an idle proxy preserves its count.

Pepys writes [events](data/event-ingest-and-queries.md) to an S2 log backed by Garage object
storage. The Pepys processor and query API share a pod so the API can read the store that the
processor builds from the log. Boxxy stores work state in SQLite and sends facts to Pepys. The file
service backs up [upload bytes and SQLite records](data/uploaded-files.md) together because it needs
both to serve an upload.

Keep one writer per store when changing how the atc gateway, Boxxy, Pepys or the file service rolls
out. When serving MCP, the gateway and Pepys API keep OAuth state on persistent volumes so pod
replacement preserves client registrations. Nixie keeps conversation data and its encryption keys in
separate databases.

Workload backups go to Cloudflare R2 object storage, and the pre-switch copy of impd's database
stays on the host. Nixie restores data with the latest published key snapshot so that restoring
older data preserves key deletions captured in that snapshot. See
[backup and recovery](data/backup-and-recovery.md).

## Deployments and health

[Release pins](deployment/release-pins.md) select versions for later deployment. Pulumi changes
edge, tailnet, cluster and impd resources and keeps stack state in R2. The release job takes the
production lock and holds applies for DNS changes or failed pre-apply drift checks.
A host switch activates a checked NixOS build through a separate gate. Use
[the deployed stack revision](deployment/pulumi-applies.md) and
[the deployed host revision](deployment/host-switches.md) to identify the last recorded deployments.
Nixie's rollout waits for impd to have its [sandbox images](deployment/guest-images.md), so the
existing pod can keep serving if the image import fails.

The Cloudflare Worker probes from outside the VM and stores its last result per target in R2. The
cluster probes daemon reachability and workload readiness. It keeps metrics in Prometheus and logs
in Loki, so the owner can investigate a failed service even while the public route answers. Keep
[both views of health](operations/health-and-alerts.md) when changing a probe, because the cluster
cannot report its own loss when the host goes down.
