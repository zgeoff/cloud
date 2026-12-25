# geoff.cloud

One OVH server, `geoffcloud-ovh`, runs a single-node k3s cluster and the imp microVMs. Cluster
services coordinate work. Host processes start the guests and handle their access to services. The
owner reaches private services over the tailnet. Cloudflare tunnels carry selected public requests
to their origins. A host network change can cut the cluster off from the daemon that starts guests.

A second machine, `geoffcloud-home`, runs imps and agent sessions at the owner's home, with an impd
and an atc daemon of its own. It also keeps a
[mirror of the owner's GitHub repos](../runbooks/github-mirror.md). It runs no cluster and takes no
public request. Neither machine depends on the other, so each keeps working when the other is down.
The `Main` run [switches both](./deployment/host-switches.md#the-home-server).

The tailnet is the private Tailscale network. An imp is a Firecracker guest, and impd is the daemon
that manages its lifecycle. The broker adds credentials to outbound guest requests when a grant
covers the request.

The atc gateway accepts calls that manage coding sessions. Nixie runs conversations and tasks, Boxxy
runs hq's work items through the flows that hq's deployment declares, Pepys turns events into
records the owner can query, and stickybeak deploys previews of commits and pull requests.

## Request paths

```mermaid
flowchart LR
    GitHub --> Tunnel[Shared Cloudflare tunnel]
    Client[Public client] --> Tunnel
    Tunnel --> Ingest[Pepys ingest]
    Tunnel --> Files[File service]
    Tunnel --> API[Pepys API]
    Tunnel --> Preview[Preview webhook]
    Tunnel --> Stickybeak[stickybeak]
    Client --> Sidecars[Workload tunnels]
    Sidecars --> Gateway[atc gateway]
    Client --> HostTunnel[Host tunnel]
    HostTunnel --> MCP[impd public listener]
    Owner[Owner on the tailnet] --> Traefik
    Traefik --> Nixie
    Traefik --> API
    Traefik --> Boxxy
    Traefik --> Stickybeak
    DeployJob[hq's deploy job on the tailnet] -->|NodePort| Boxxy
    Traefik -->|Forwarder logs| Ingest
    Owner --> Link[Preview link]
    Link -->|Redirect to running guest| GuestProxy[impd guest proxy]
    GuestProxy --> App[Preview app]
```

Register each tunnel hostname as public in the exposure registry for Pulumi. Check callers
separately. Cloudflare Access gates public browser sign-in for atc and Pepys. Those services
authorize public MCP calls at their origins, and impd handles its own OAuth. Keep Pepys `/rpc`
private because it has no credential check. Every webhook origin verifies GitHub's signature. The
file API checks role tokens. GitHub can show uploads using public file URLs. See
[traffic](network/traffic.md) for the routes and
[identity and credentials](network/identity-and-credentials.md) for the caller checks.

## The host, cluster and guests

```mermaid
flowchart TB
    subgraph Server[OVH server]
        subgraph Cluster[k3s]
            Gateway[atc gateway]
            Nixie
            Boxxy
            Stickybeak[stickybeak]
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
        Gateway --> ATC
        ATC --> Impd
        Nixie -->|impd tailnet address| Impd
        Stickybeak -->|impd tailnet address| Impd
        Preview --> Impd
        Impd --> Guests
        Guests --> Broker
        Broker --> Models
        Podman -->|Host bridge relays| Services
    end
```

Keep the cluster and guest networks apart. The host drops forwarded traffic from pod interfaces to
the Podman subnet and from the imp bridge to cluster ranges. The broker reaches 1Password Connect,
Pepys ingest, Boxxy and stickybeak through host relays. When you change a listener or relay, update
the shared topology and exposure registry so the firewall permits the caller's route to the origin.
See [traffic](network/traffic.md) for the network boundaries and relay paths.

Pepys verifies guest identity on its ingest route. Pulumi refuses to deploy it without the trust
document that carries impd's verification keys.

The atc daemon prepares the workspace for a [coding session](compute/coding-sessions.md). The
[Git mirror service](compute/git-clone-sources.md) returns a clone source for a public repository
only after it finds the requested commit. The [preview service](compute/preview-lifecycle.md)
follows webhook updates to the head of each pull request with a preview stack. You can boot or wake
a preview guest through its tailnet link. impd reserves [memory](compute/guest-memory.md) for Nixie
sandboxes. The [model proxies](compute/model-spend.md) refuse new calls on routes where recorded
spend has reached the limit.

## Live state and recovery

The host keeps k3s server state and local volumes on an encrypted ZFS volume. imp-host mounts a
separate encrypted dataset for impd state, guest disks and images. If the datasets fail to mount,
you can boot the host for repair. Services that need the mounts stay down. systemd blocks k3s
startup if its server CA certificate or SQLite datastore is missing. See
[host storage](data/host-storage.md).

The preview service keeps pull request heads and build status on the host, while the built apps live
on guest disks. You can stop an idle proxy without losing its count because the spend records stay
on the host.

Pepys writes [events](data/event-ingest-and-queries.md) to an S2 log backed by Garage object
storage. The Pepys processor and query API share a pod so the API can read the store that the
processor builds from the log. Boxxy stores work state in SQLite, and stickybeak its preview
records. The file service backs up [upload bytes and SQLite records](data/uploaded-files.md)
together because it needs both to serve an upload.

Keep one writer per store when changing how the atc gateway, Boxxy, Pepys, stickybeak or the file
service rolls out. When serving MCP, the gateway and Pepys API keep OAuth state on persistent
volumes so pod replacement preserves client registrations. Nixie keeps conversation data and its
encryption keys in separate databases.

Find workload backups in Cloudflare R2 object storage and the pre-switch copy of impd's database on
the host. Nixie restores data with the latest published key snapshot so that restoring older data
preserves key deletions captured in that snapshot. stickybeak has no backup, because it can deploy
its previews again. See [backup and recovery](data/backup-and-recovery.md).

## Deployments and health

Choose versions for later deployment with [release pins](deployment/release-pins.md). Pulumi changes
edge, tailnet, cluster and impd resources and keeps stack state in R2. The release job takes the
production lock and applies every merged change except one that changes the tailnet policy, or
deletes or replaces the Kubernetes provider or a namespace, which it holds for the owner. A host
switch activates the new build without checking that the cluster can talk to it. Use
[the deployed stack revision](deployment/pulumi-applies.md) and
[the deployed host revision](deployment/host-switches.md) to identify the last recorded deployments.
Nixie's rollout waits for impd to have its [sandbox images](deployment/guest-images.md), so the
existing pod can keep serving if the image import fails.

The Cloudflare Worker probes from outside the server and stores its last result per target in R2.
The cluster probes daemon reachability and workload readiness. The owner can use the cluster's
metrics in Prometheus and logs in Loki to investigate a failed service even while the public route
still responds. When you change a probe, keep
[both views of health](operations/health-and-alerts.md) because the cluster cannot report an outage
when the host goes down.
