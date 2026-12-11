# The tailnet

The owner's Tailscale tailnet is the estate's private network: the host, impd and the owner's
devices meet on it, and nothing private is reachable from outside the host any other way. Pulumi
owns the whole tailnet policy file, so the code in `infra/` is the complete list of who may reach
what, and a rule that is not in the code does not survive the next apply.
[Firewalls](./firewalls.md) covers the host's own filtering of what arrives over the tailnet, and
[public ingress](./public-ingress.md) covers the public routes.

## One file, owned whole

Pulumi's Tailscale `Acl` resource replaces the live policy file with the one the program builds in
[`tailnet-policy.ts`](../../../infra/tailnet/tailnet-policy.ts). That makes the policy reviewable as
code, and it makes every apply destructive for a rule someone added in the admin console. The owner
therefore reviews the diff of any preview that changes the policy before it applies, and a test pins
the whole policy object, so a change to it is always a visible change to the test as well.

## Identities

A tagged node holds only what a grant gives it, while a member's device reaches every device on any
port except the host's k3s API.

| Identity           | Holder                                       | Reaches                                                                     |
| ------------------ | -------------------------------------------- | --------------------------------------------------------------------------- |
| a member's device  | the owner's devices, the PC among them       | every device on any port but the host's k3s API; the host's HTTPS for nixie |
| the PC (`home-pc`) | the owner's WSL node, where Pulumi runs      | the host's k3s API, beside a member's reach                                 |
| `tag:cloud`        | the host's node, and through it every pod    | the PC's atc daemon; impd's node for HTTPS                                  |
| `tag:imp`          | impd's node on the host                      | other `tag:imp` nodes' API                                                  |
| `tag:cloud-deploy` | the prod apply job's ephemeral runner node   | the host's k3s API and Grafana's NodePort; impd's node for HTTPS            |
| `tag:boxxy-deploy` | the boxxy deploy job's ephemeral runner node | nothing, because the policy gives it no grant                               |

A pod has no tailnet identity of its own. Its traffic leaves through the host's node, so the tailnet
sees the cluster as a whole as `tag:cloud`, and only the cluster's own egress policies narrow which
pod uses a grant ([which pod uses each grant](#which-pod-uses-each-grant)). The grants for
`tag:cloud` are single ports to single hosts: the PC's daemon port, and impd's HTTPS port, which the
policy names as the health probe's grant. Each grant names its destination by a host alias for one
node rather than by a tag, so a later node with the same tag gains nothing.

nixie's pod calls impd's API over the same route, so `tag:cloud` holds a second grant to impd's node
for HTTPS, named in the policy as nixie's route to impd
([nixie](../workloads/nixie.md#reaching-impd)). It matches the probe's grant exactly and gives the
cluster nothing beyond it. Tailscale takes the union of the grants that match a connection, so the
route stays open while either grant stands.

Members hold a second grant, to the host's HTTPS port for nixie, beside the grant that lets them
reach every device. nixie's route has its own grant, so it stays open if the wider grant narrows.

Over the tailnet, the host's k3s API is open to two sources only: the PC, where the owner runs
Pulumi's preview, apply and drift check, and the prod apply job's runner. A cluster credential that
leaves the host, in a disk snapshot or a copied kubeconfig, therefore works from no other member
device. A grant can only add access, so the members' wide grant lists every protocol and port that a
wildcard covers except TCP on the API port, and a further grant gives members that port back on
every node except the host. The host is the only `tag:cloud` node, so that grant lists member
devices, `tag:imp` and `tag:cloud-deploy`. The owner runs kubectl by hand on the host over Tailscale
SSH, which needs no grant to the API port.

impd's nodes reach only each other's API, which impd needs to move an imp between hosts. imp's
end-to-end suites run on tailnets that hold no production service, so the policy holds no tag and no
grant for a test node, and a test run never reaches a live impd
([imp's e2e nodes](../../runbooks/imp-e2e-tailnet.md)).

The prod apply job's runner joins for one run as `tag:cloud-deploy`, through a federated identity
that GitHub's token for the job proves, so no key for it is stored anywhere. The runner holds
full-account cloud credentials for the run, so its grants are kept to three ports: the host's k3s
API, which Pulumi drives the cluster through; the host's Grafana NodePort, which Pulumi's Grafana
provider reads Grafana's service accounts through; and HTTPS on impd's node, for impd's API. impd
serves its imps' HTTPS routes on that same port, and a grant can't tell the names apart, so the
runner reaches those routes too, as `tag:cloud` does through the same port. No SSH rule lists it as
a destination ([infrastructure as code](../infrastructure-as-code.md#the-apply-job)).

`tag:boxxy-deploy` names the boxxy deploy job's runner, an ephemeral node that a federated identity
of its own admits for one run, so no key for it is stored anywhere. The policy gives the tag no
grant, so a node that holds it reaches no other node.

Each tag owns itself as well as being owned by the tailnet's admins, because Tailscale lets an OAuth
client mint keys only for tags its own tags own. Pulumi's OAuth client carries `tag:cloud` and
`tag:imp`, and Pulumi mints the host's and impd's auth keys with it.

## Which pod uses each grant

Kubernetes NetworkPolicies, which Pulumi creates beside the workloads, decide which pod on the host
uses each `tag:cloud` grant and each port on the host's tailnet address. Every namespace holds a
deny that refuses its pods the tailnet range and Podman's subnet, and leaves every other address
open, because a pod reaches the Kubernetes API on the host's public address. An allow beside each
workload selects its pods by label and gives them back one address and port per destination.

| Destination                                          | Through                    | Pods that may reach it                                       |
| ---------------------------------------------------- | -------------------------- | ------------------------------------------------------------ |
| the host's atc daemon, on the host's tailnet address | local delivery on the host | the atc gateway, the atc daemon probe                        |
| the PC's atc daemon                                  | the grant to the PC        | the atc gateway, the atc daemon probe                        |
| impd's HTTPS on its node                             | the grants to impd's node  | the imp health probe, nixie's pod, nixie's sandbox image Job |
| the preview webhook, on the host's tailnet address   | local delivery on the host | cloudflared                                                  |
| the preview links, on the host's tailnet address     | local delivery on the host | none                                                         |
| impd's plain API on Podman's subnet                  | the host's Podman bridge   | none                                                         |

The host's own forward rule drops every pod's traffic to Podman's subnet beside the deny
([firewalls](./firewalls.md)). A pod on the host's network, such as the node exporter, sends from
the host's own addresses, so no NetworkPolicy applies to it.

kube-router, the policy engine inside k3s, filters a pod's packets before the host masquerades them
to its own address, so a policy sees which pod sent each packet on the tailnet and on the host's own
ports alike. The policies only narrow which pod uses a grant, and prove no identity: each daemon's
bearer token and impd's token still check every call. The tokens alone guard the moment after a pod
starts, before kube-router writes the pod's rules. The NixOS check `network-policy` runs the
policies on k3s in a VM and dials each destination from an allowed pod and from a pod beside it.

## SSH

Tailscale SSH replaces public SSH to the host. An admin reaches a `tag:cloud` host as root or as any
non-root user with no browser check, because scripts and agents connect unattended and a check would
ask for a browser login again on a timer. A member reaches their own devices with the check. The
host's sshd runs with keys only, and both the host's own firewall and the cloud firewall keep its
port off the internet ([firewalls](./firewalls.md)).

Tailscale SSH logs each session's full remote command line in the host's journal, and Alloy ships
the journal to Loki, so never put a secret in an SSH command line ([secrets](../secrets.md)).

## Names

MagicDNS names every node: the host is `geoffcloud` on the tailnet, and impd's node is
`imp-geoffcloud`. impd's HTTPS names under `impz.geoff.cloud` are public DNS records that point at
that node's tailnet address, so they resolve anywhere and answer only on the tailnet
([imp on the host](../host/imp.md#dns-and-certificates)). nixie's name, `nixie.geoff.cloud`, follows
the same pattern at the host's own tailnet address.
