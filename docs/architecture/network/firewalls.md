# Firewalls

Four layers filter traffic to the host, and each covers a gap in the one before it. Once attached,
Onidel's cloud firewall, outside the VM, admits only Tailscale's port and ICMP from the internet.
NixOS's own nftables table filters what reaches the host and what it forwards, and trusts the
tailnet and the cluster's interfaces. A table of this repo's own narrows the ports that the trusted
interfaces would otherwise leave open, closes the host's SSH to pods, and keeps pods away from
Podman's bridge, and imp adds tables that keep its imps away from the cluster. For who may reach the
host over the tailnet in the first place, see [the tailnet](./tailnet.md).

## The cloud firewall

Onidel's cloud firewall sits outside the VM, so it holds even when the host's own rules are wrong.
Pulumi declares it as a firewall group whose rules admit Tailscale's direct-connection port and
ICMP. The group closes every port it does not list, but only once it is attached to the VM. The
program attaches it when the stack config records that the host answers on the tailnet, and drops
the group's public SSH rule at the same moment, so public SSH lasts only as long as a new host needs
it to come up on the tailnet.

## The host's tables

NixOS never flushes the whole ruleset on a reload, because a flush would delete the tables that imp,
k3s and Podman's network backend load. The host runs these nftables tables side by side:

| Table              | Loaded by    | Job                                                                              |
| ------------------ | ------------ | -------------------------------------------------------------------------------- |
| `inet nixos-fw`    | NixOS        | the host's input and forward firewall                                            |
| `inet cloud_host`  | this repo    | narrows host ports, closes SSH to pods, and drops pod traffic to Podman's subnet |
| `inet imp-forward` | imp's module | drops traffic from imp-host's bridge to the cluster's ranges                     |
| `inet imp_egress`  | imp-host     | each imp's egress policy, inside the imp-host container                          |

k3s and netavark, Podman's network backend, load their own tables as well, for the cluster's
networking and the containers' bridge.

### NixOS's table

NixOS's table admits nothing from the public interface but Tailscale's port and ICMP. A port that
imp's module publishes through Podman's port forwarding never meets that input rule, so the
`exposure` check requires a registry entry for such a port instead
([the exposure registry](#the-exposure-registry)). ICMP stays open because path MTU discovery needs
ICMP's fragmentation-needed and ICMPv6's packet-too-big messages, and ping checks that the host is
reachable. OpenSSH's NixOS module opens its port on every interface by default, so the host turns
that off, and sshd answers only through the trusted interfaces. The table trusts the tailnet
interface and the cluster's pod and overlay interfaces as sources, because pods reach the API server
and the kubelet on the host, and the tailnet is already filtered by the tailnet policy. It filters
forwarded traffic too, so no public packet reaches a pod or a NodePort, and it forwards the pods'
own traffic. It does not trust Podman's bridge, so a container on it reaches the host only on the
three bridge relays' ports.

### The narrowing table

The atc daemon listens on the host's tailnet address, so NixOS's table alone would admit the
daemon's port from every tailnet device the policy lets reach the host, and every member's device
can reach it. This repo's table runs before NixOS's and admits the daemon's port on two paths. The
first is a pod address arriving on the pod interface, which is the path the gateway's traffic takes
to the host's own address. The second is the owner's PC's tailnet address on the tailnet interface,
so the PC's atc client reaches the cloud daemon directly. The table drops the port from every other
source, the rest of the tailnet and the host's loopback included. A drop in any input chain is
final, and an accept here only passes the packet on to NixOS's table, which trusts both interfaces.

The same table admits the port of each bridge relay only from Podman's subnet on Podman's bridge, so
only a container on the host reaches a relay. The relays carry imp-host's requests to
[1Password Connect](../workloads/onepassword-connect.md), to [pepys](../workloads/pepys.md) ingest
and to the [boxxy](../workloads/boxxy.md) worker Service, each on its own port and each from one
module. kube-router accepts a packet whose source is one of the node's own addresses before it
applies any network policy, so a relay's dial from the host needs no ipBlock in the Service's
policy. These rules are narrower than the trust they sit under, and neither stops a pod on the host
from reaching the daemon's port. The daemon's bearer token guards it.

The same input chain drops SSH's port from the pod and overlay interfaces before any admission runs.
NixOS's table trusts those interfaces, so without the drop every pod would reach sshd, and no pod
needs it. The trust exists so that pods reach the API server, the kubelet and node-exporter. sshd
answers on the tailnet interface, and Tailscale SSH is the access path.

The same table's forward chain drops every forwarded packet from the pod and overlay interfaces to
Podman's subnet, so no pod reaches imp-host on any port. imp-host filters inbound traffic only from
its imps ([imp on the host](../host/imp.md#how-impd-is-reached)), so without the drop a pod would
reach impd's plain-HTTP API and imp-host's other listeners without the tailnet grant. NixOS's
forward chain accepts the pods' traffic, and kube-router accepts traffic that its network policies
allow with a mark in iptables' forward chain. The drop in this repo's table is final whatever those
chains accept, because a drop in any base chain is final. The host loads it with the rest of its
firewall, so it holds before kube-router programs a new pod. A pod that a NetworkPolicy lets use
impd reaches it at its tailnet name instead, and a bridge relay takes traffic from Podman's bridge
to the host itself, so neither path crosses the drop.

### imp's tables

imp's module loads a table that drops new flows from imp-host's bridge to the cluster's pod and
service ranges, because an imp is an agent sandbox and must not reach a workload. The same drop
stops imp-host from reaching 1Password Connect's Service itself, so the host relays the requests for
it. impd keeps each imp's egress policy in a table of its own inside the imp-host container, outside
the host's view.

## The exposure registry

The exposure registry in the topology package lists every public route and port, and each port the
host keeps to the tailnet or to itself, with its scope and its reason. The parts of the estate that
open a host port, a tunnel hostname or a front route read the registry instead of a list of their
own, and a check compares the rest with it, so none of those can go public without an entry that
records why. The last two kinds in the table are records that no code enforces. The registry's
[reference table](../../reference/exposure.md) is generated from it.

| Kind               | Read by                                                                  | Checked by                                                            |
| ------------------ | ------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| host port          | the host's public ports and admissions, edge rules, nixie's ingress port | the `exposure` NixOS check, against the evaluated host config         |
| tunnel hostname    | the tunnel's routes                                                      | the Pulumi program, which refuses a hostname not listed public        |
| imp-host port      | impd's `IMP_HOST_TCP_PORTS`; no host rule                                | the `exposure` NixOS check, against impd's setting and the unit       |
| front route        | the host's TLS front, its DNS records; no entry uses it now              | the `exposure` NixOS check, against the evaluated host config         |
| tailnet hostname   | pepys's tailnet route                                                    | the Pulumi program, which refuses a pepys tailnet hostname not listed |
| tailnet capability | nothing                                                                  | nothing                                                               |
| Worker URL         | nothing                                                                  | nothing                                                               |

The `exposure` check reads NixOS's evaluated firewall and fails on any difference in either
direction. A port open on every interface needs a public entry. A tailnet entry covers a port that
answers on the trusted tailnet interface, where only a device with a tailnet grant to that port
reaches it. When that port is open on every interface, as OpenSSH's default opens it, the check
fails. A port open on one interface, or narrowed by the narrowing table, needs a host-scope entry
for that interface. An interface with a default route or a static address faces outside the host, so
a port open there needs a public entry, and no host-scope entry may name it. Each port that imp's
module publishes reaches its container past NixOS's table, through Podman's port forwarding, so it
needs a public entry as well. A port that imp publishes on the loopback address alone needs a
host-scope entry for the loopback interface instead. Each route of the host's TLS front needs a
public front-route entry with the same hostname, upstream and paths, in either direction, so the
front cannot pass a path that the registry does not list. A port range or a hand-written input rule
cannot be matched with an entry, so the check fails on either.

An imp-host port entry records a port that a service in imp-host's network holds and only imps
reach. Each port in impd's `IMP_HOST_TCP_PORTS` needs an entry, each entry needs its port listed
there, and the `git-mirror` entry names the address and port that the `git daemon` unit listens on,
in either direction.

Each public route, which is a public entry of any kind but a host port, names its auth layer: the
part that authenticates each call it carries, such as the workload's own OAuth server or a webhook's
signature. When a route goes public later, reuse an auth layer that another entry holds where one
fits, instead of inventing a new one. The registry's schema refuses a public route without an auth
layer, and any other entry that names one. The topology package parses the registry when it loads,
so a bad entry fails the Pulumi program before it plans a resource, and fails every script that
reads the registry. A public host port names its edge rule instead, because Onidel's edge firewall
and the host's own firewall decide who reaches it.

## NodePorts

kube-proxy routes a NodePort through forwarding rather than input, so the input firewall never sees
it. k3s therefore binds NodePorts to the tailnet's address range only, and Grafana's NodePort
answers on the host's tailnet address and nowhere else
([observability](../workloads/observability.md)).
