# Network traffic

HTTPS clients resolve tunnel hostnames to Cloudflare's proxy, which forwards requests through the
tunnels. They resolve tailnet hostnames to Tailscale addresses. The host firewall, Kubernetes
NetworkPolicy and impd govern connections at the host, pod and guest boundaries. For each boundary a
request crosses, configure a route and grant permission.

```mermaid
flowchart LR
    Internet["Tunneled HTTPS"] --> Edge["Cloudflare proxy"]
    Edge --> Shared["Shared cloudflared"]
    Edge --> Sidecar["Workload cloudflared"]
    Edge --> HostConnector["Host cloudflared"]
    Shared --> Services["Cluster Services"]
    Sidecar --> Workload["Workload loopback"]
    HostConnector --> MCP["impd public listener on host loopback"]
    Tailnet["Tailnet client"] --> Traefik["Traefik tailnet host port"]
    Traefik --> Pods["Workload pods"]
    Tailnet --> Imp["imp-host HTTPS on its own tailnet address"]
    Imp --> Guest["Guest"]
    Guest --> Broker["Broker in imp-host"]
    Broker --> Relays["Host firewall → Podman bridge relays"]
    Relays --> Services
```

The tailnet is the owner's private Tailscale network. A connector is a cloudflared process that
opens a tunnel to Cloudflare and forwards requests to a service. A ClusterIP is the stable virtual
address of a Kubernetes Service. An imp is a microVM, and imp-host is the Podman container that runs
impd and the guests. The broker in imp-host forwards requests that a guest has a grant to make.

For what the broker grants and what each service checks after a connection arrives, see
[identity and credentials](./identity-and-credentials.md).

## Public HTTPS

Pulumi points proxied CNAME records at Cloudflare tunnels. On the production public interface, admit
only Tailscale's direct UDP traffic and ICMP in the NixOS firewall because tunneled HTTPS uses the
connectors' outbound connections. Update the exposure registry when you change listener bindings or
firewall rules. The tunnel builder refuses hostnames without a public tunnel entry, and the host
checks compare declared exposures with firewall rules and selected listener settings.

The shared connector runs in k3s. It reaches files and Pepys through cluster Services. The files
service receives requests for its whole hostname and checks which requests to serve. stickybeak
takes GitHub's deliveries at `stickybeak-webhook.geoff.cloud`, through a cluster Service of their
own, and the tunnel routes only `/webhook` there. Its webhook listener has a port apart from the
API's, so the public route can't reach the API or a preview link. To set up or check that webhook,
see [Operate stickybeak](../../runbooks/stickybeak.md). Pepys exposes only the ingest paths marked
public and the API's MCP and OAuth endpoints. Keep the API's `/rpc` off that tunnel because the API
does not check a credential there.

The boxxy server's public door, which stack config `boxxy.publicDoor` turns on, takes the same
route: the connector reaches the door's ClusterIP Service on its own port, and the tunnel carries
only `/mcp`, the OAuth paths and the `.well-known` metadata at `boxxy.geoff.cloud`. Keep the
server's `/rpc` off that tunnel: the door answers only its own routes.

The atc gateway has a separate connector beside it and receives tunnel requests over pod loopback.
The gateway also serves in-cluster callers, so keep its trust of forwarded client addresses
restricted to loopback. impd has a separate connector on the host, which reaches the public MCP
listener published on host loopback. The host skips that connector until its tunnel token exists.
Keep the public MCP listener separate from impd's private API.

Cloudflared uses the first matching rule and returns `404` when none matches. Anchor any path
pattern at both ends. Keep the gateway's `/rpc/<procedure>` rule restricted to its permitted path
segments. Cloudflared validates Cloudflare Access tokens on the owner-only browser sign-in routes
for the gateway, Pepys and the boxxy door. Each service checks requests to its machine routes. impd
handles its own sign-in. Pulumi requires the owner's address for an Access-protected route and a
tunnel for a dedicated route.

## Tailnet ingress and host ports

DNS-only A records for the configured nixie, Pepys, boxxy and stickybeak routes point at the host's
tailnet address. Traefik serves them through an HTTPS host port on that address. The listener can
stay private because Pulumi gets its certificates through DNS validation. Traefik sends nixie's
`/rpc` prefix to its API and the rest to its web client.

The private Pepys API serves its whole hostname, including `/rpc` and the workflow status feed under
`/rpc/feeds/`, whose live read stays open for minutes. `/rpc` checks no credential, so the public
tunnel passes none of it. The boxxy server reads the feed inside the cluster, through the
`pepys-host` Service on the API port. Keep the Pepys ingress policy admitting the boxxy pod to that
port, and keep the boxxy namespace's egress deny open to the cluster's addresses.

On the forwarder hostname, Traefik accepts only `/forwarded/v1/logs` and limits body size and
concurrent requests. When you change the Kubernetes rule that admits Traefik to the ingest port,
keep the path restriction in Traefik.

Traefik also serves `boxxy-api.geoff.cloud` and sends every path to the boxxy server. The `boxxy`
Service is a NodePort too, 30090, which k3s binds to the tailnet range only. hq's deploy job calls
the server at the host's tailnet address on that port, from a GitHub runner on the tailnet, and
never through Traefik. The server's ingress policy admits Traefik's pods and the tailnet's address
range to its port, because kube-router filters a NodePort's traffic before kube-proxy masquerades
it. The public door has a ClusterIP Service of its own, because a NodePort Service opens a node port
for each of its ports. The policy admits only the shared tunnel's cloudflared to the door's port.

The owner's agents on home-pc reach Grafana's MCP server at `http://geoffcloud-ovh:18089/mcp`,
through a relay on the host's tailnet address that dials the server's fixed ClusterIP. The server
asks for no token, so `inet cloud_host` admits home-pc's tailnet address alone to the relay's port,
and the server's ingress policy refuses every pod on the pod network. Keep the server's Service off
NodePorts, because kube-proxy forwards a NodePort's traffic outside the host's input rules, so any
tailnet member could use it. The server refuses a request whose Host header doesn't name the host
and the relay's port, so a web page open on home-pc can't reach it by pointing a DNS name of its own
at the host.

boxxy's bug builds on the home server read Grafana at `grafana.imp.internal`, through a second
Grafana MCP server that serves nothing else. A relay on each server carries the requests, and the
last one dials this server's own fixed ClusterIP. The server checks a bearer token on every request
and has only the tools that read metrics, logs and alert history. It refuses a log query that names
no particular stream, covers more than seven days or would read more than 200 MB, because every
caller shares Loki's memory. Loki refuses any caller's filtered log search or count that would read
more than 500 MB.

stickybeak serves its API and its preview links at `stickybeak.geoff.cloud`. The API checks a bearer
token, and a preview link checks no credential, so keep the hostname off the tunnels. Its ingress
policy admits Traefik's pods to the API's port, and the shared tunnel's cloudflared to the webhook's
port alone.

impd publishes DNS-only A records for `dash.impz.geoff.cloud` and `*.impz.geoff.cloud` at imp-host's
separate tailnet address. impd also owns `_acme-challenge.impz.geoff.cloud`, which it writes to get
its certificate. imp-host serves the dashboard and routes each guest hostname to that guest's web
service. Keep the bare `impz.geoff.cloud` on Pulumi's public tunnel.

Tailscale grants add access. The production apply runner and `home-pc` can reach the host's
Kubernetes API port over TCP through explicit grants. The broad member grant excludes TCP on that
port. The runner also has grants for Grafana and impd HTTPS. Kube-proxy restricts Grafana's NodePort
to tailnet destination addresses because destination translation sends those packets through
forwarding, outside the host's input rules. hq's deploy runner joins as `tag:boxxy-deploy`, through
a federated identity of its own, so no key for the tag is stored anywhere. Its one grant is the
boxxy NodePort. It never gets the host's 443, because a grant can't tell apart the names that
Traefik serves on one port. Tailscale SSH to the cloud host requires an admin.

## Host firewall and pod policies

NixOS trusts the tailnet and pod interfaces for host input. The earlier `inet cloud_host` chain can
still drop traffic they would admit, including SSH from pods. The chain admits TCP traffic that
matches the rule's interface, source range and destination address, then drops other traffic to that
port. NixOS must still pass admitted packets. When a gateway pod connects to the atc daemon on the
host's tailnet address, the packet arrives on `cni0` with the pod's source address. The separate
rule for `home-pc` matches traffic arriving on `tailscale0`. Keep `networking.nftables.flushRuleset`
off so a host firewall update preserves the tables that imp, k3s and Podman install. imp's
`inet imp_egress` table is in the imp-host container's network, so the host doesn't list it.

The standard namespace egress policy excludes the tailnet and Podman ranges while leaving pod
traffic, CoreDNS and the Kubernetes API available. k3s uses separate upstream DNS resolvers because
pods cannot use the host's MagicDNS resolver. When you add an exception, match the workload label,
destination address and port together. The gateway can reach the daemons on the host, home-pc and
the home server. nixie can reach impd's HTTPS listener and the model gateway's control relay.
stickybeak can reach impd's HTTPS listener, which also serves each of its previews. The boxxy server
can reach impd's HTTPS listener, where it creates and drives its review imps. A policy matches an
address and a port, so that rule admits the previews too. The control relay receives pod traffic on
the host's tailnet address and dials the control listener on host loopback. The host independently
drops pod forwarding to the Podman subnet, even if a Kubernetes rule would allow the flow.

Deny egress by default in Pepys and allow each workload to reach only the peers and ports it needs.
Select CoreDNS pods in DNS rules because the policy matches the destination after Service address
translation. Allow internet egress only for ingest and backup, on TCP 443 outside the excluded
private and link-local ranges. Ingress policies admit named callers to workload ports. Keep
namespace and pod selectors in the same peer when both must match.

## Guest traffic and bridge relays

The imp forwarding rules block connections initiated from the Podman bridge to the k3s pod and
Service ranges. For a granted request to 1Password Connect, Pepys ingest, the boxxy server's `/rpc`
or the stickybeak API, the broker connects to a relay on the host's Podman bridge address. The relay
opens a new TCP connection from the host to a fixed ClusterIP. Keep those Service addresses stable.
On the home server, the relays for 1Password Connect, Pepys ingest and the stickybeak API dial a
relay on geoffcloud-ovh's tailnet address, which connects to the ClusterIP. k3s admits traffic from
its own node ahead of pod ingress policies, so the relay still works where a direct pod connection
would be refused. The Git mirror serves guests inside imp-host's network, through a port that impd
admits with `IMP_HOST_TCP_PORTS`. See [Git clone sources](../compute/git-clone-sources.md) for when
a session uses that path.

The bridge firewall rules can match imp-host's source subnet. Guest traffic that imp-host
masquerades can appear to come from the broker. impd's `public` egress policy blocks a guest's
forwarding to the host's bridge address, so preserve that policy when you change a listener there.
The broker runs outside the guest's egress boundary and can still reach the model gateway's
listener.
