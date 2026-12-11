# Network traffic

HTTPS clients reach Cloudflare via tunnel hostnames and Tailscale addresses via tailnet hostnames. DNS selects the entry point, and the receiving proxy decides which paths to forward. The host firewall, Kubernetes NetworkPolicy and impd govern connections at the host, pod and guest boundaries. A request that crosses those boundaries needs a route and permission at each one.

```mermaid
flowchart LR
    Internet["Tunneled HTTPS"] --> Edge["Cloudflare proxy"]
    Edge --> Shared["Shared cloudflared"]
    Edge --> Sidecar["Workload cloudflared"]
    Edge --> HostConnector["Host cloudflared"]
    Shared --> Services["Cluster Services"]
    Shared --> Webhook["Host firewall → preview webhook"]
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

The tailnet is the owner's private Tailscale network. A connector is a cloudflared process that opens a tunnel to Cloudflare and forwards requests to a service. A ClusterIP is the stable virtual address of a Kubernetes Service. An imp is a microVM, and imp-host is the Podman container that runs impd and the guests. The broker in imp-host forwards requests that a guest has a grant to make.

For what the broker grants and what each service checks after a connection arrives, see [identity and credentials](./identity-and-credentials.md).

## Public HTTPS

Pulumi points proxied CNAME records at Cloudflare tunnels. Tunneled HTTPS uses the connectors' outbound connections, so the Onidel firewall and NixOS need to admit only Tailscale's direct UDP traffic and ICMP on the public interface in production. Keep the exposure registry in step with the bindings and admissions. The tunnel builder refuses hostnames without a public tunnel entry, and the host checks compare declared exposures with firewall rules and selected listener settings.

The shared connector runs in k3s. It reaches files and Pepys through cluster Services, and dials the preview webhook on the VM's tailnet address through a pod-only firewall admission. The files service gets its whole hostname and decides which requests it serves. The preview tunnel routes only `/webhook`, and the listener requires a signed POST. Pepys exposes only the ingest paths marked public and the API's MCP and OAuth endpoints. Keep the API's `/rpc` off that tunnel because the API does not check a credential there.

The atc gateway and boxxy public door have separate connectors beside their workloads and receive tunnel requests over pod loopback. The gateway also serves in-cluster callers, so keep its trust of forwarded client addresses restricted to loopback. impd has a separate connector on the VM, which reaches the public MCP listener published on host loopback. The host skips that connector until its tunnel token exists. Keep the public MCP listener separate from impd's private API.

Cloudflared uses the first matching rule and returns `404` when none matches. Anchor path allowlists at both ends, and keep the gateway's `/rpc/<procedure>` rule restricted to its permitted path segments. Cloudflared validates Cloudflare Access tokens on the owner-only browser sign-in routes for the gateway, boxxy and Pepys. Their machine routes reach the service for its own checks. impd handles its own sign-in. Pulumi refuses to wire an Access-protected route without the owner's address or a dedicated route without its tunnel.

## Tailnet ingress and host ports

DNS-only A records for configured nixie and Pepys routes point at the VM's tailnet address. Traefik serves nixie and configured Pepys routes through an HTTPS host port on that address. Pulumi gets its certificates through DNS validation, so the listener can stay private. Traefik sends nixie's `/rpc` prefix to its API and the rest to its web client. The private Pepys API serves the whole hostname, including `/rpc`. For the forwarder hostname, Traefik accepts only `/forwarded/v1/logs` and limits body size and concurrent requests. Kubernetes admits Traefik to the ingest port, so preserve the path restriction in Traefik when changing that rule.

impd publishes DNS-only A records for `dash.impz.geoff.cloud` and `*.impz.geoff.cloud` at imp-host's separate tailnet address. That node serves the dashboard and routes a guest hostname to its web service. Keep the bare `impz.geoff.cloud` on Pulumi's public tunnel. When a preview can serve, the tailnet listener redirects to its guest hostname. See the [preview lifecycle](../compute/preview-lifecycle.md) for when the service can redirect.

Tailscale grants add access. The broad member grant leaves out TCP on the Kubernetes API port, so the production apply runner and `home-pc` can reach the VM on that port through explicit grants. The runner also has grants for Grafana and impd HTTPS. Kube-proxy restricts Grafana's NodePort to tailnet destination addresses because destination translation sends those packets through forwarding, outside the host's input rules. Tailscale SSH to the cloud host requires an admin.

## Host firewall and pod policies

NixOS trusts the tailnet and pod interfaces for host input. The earlier `inet cloud_host` chain can still drop traffic they would admit, including SSH from pods. Its TCP admissions match interface, source range and destination address, then drop other traffic to that port. An admission still needs NixOS to pass the packet. The atc daemon illustrates the distinction. A gateway pod dials the host's tailnet address, but the packet arrives on `cni0` with its pod source address. The separate `home-pc` admission matches traffic arriving on `tailscale0`. Keep `networking.nftables.flushRuleset` off so a host firewall update preserves the tables that imp, k3s and Podman install.

The ordinary namespace egress policy excludes the tailnet and Podman ranges while leaving pod traffic, CoreDNS and the Kubernetes API available. k3s uses separate upstream DNS resolvers because pods cannot use the host's MagicDNS resolver. Add exceptions by workload label and by destination address and port together. The shared connector can dial the preview webhook, and the gateway can dial the host and home-pc daemons. nixie can reach impd's HTTPS listener and the model gateway's control relay. The relay receives pod traffic on the host's tailnet address and dials the control listener on host loopback. The host independently drops pod forwarding to the Podman subnet, even if a Kubernetes rule would allow the flow.

Pepys starts from deny-all egress and gives its workloads the peers and ports they need. Its DNS rules select CoreDNS pods because the policy sees the destination after Service address translation. Only ingest and backup receive internet egress, on TCP 443 outside the excluded private and link-local ranges. Ingress policies admit named callers to workload ports. Keep namespace and pod selectors in the same peer when both must match.

## Guest traffic and bridge relays

The imp forwarding rules block connections initiated from the Podman bridge to the k3s pod and Service ranges. For a granted request to 1Password Connect, Pepys ingest or the boxxy worker, the broker connects to a relay on the VM's Podman bridge address. The relay opens a new TCP connection from the host to a fixed ClusterIP. Keep those Service addresses stable. k3s admits traffic from its own node ahead of pod ingress policies, so the relay still works where a direct pod connection would be refused. Keep the boxxy worker relay separate from the owner listener, which takes no token. The Git mirror serves guests inside imp-host's network, through a port that impd admits with `IMP_HOST_TCP_PORTS`. See [Git clone sources](../compute/git-clone-sources.md) for when a session uses that path.

The bridge admissions can identify imp-host's source subnet, but guest traffic masqueraded by imp-host can look like broker traffic. For preview guests, impd's `public` egress policy blocks forwarding to the VM's bridge address. The preview service reapplies the policy before it wakes or redirects to an existing guest, and keeps its bridge model listener closed at startup until it updates every guest it lists. Preserve the guest policy when changing that listener. The broker runs outside the guest's egress boundary and can still reach it.
