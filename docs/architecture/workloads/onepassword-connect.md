# 1Password Connect

A granted imp reads items from the owner's 1Password vault `imp` through a 1Password Connect server
in the cluster, and the imp never holds the Connect token. imp's credential broker holds the token
and adds it to each request, so the guest sees only a placeholder. Connect has no public route, and
imp-host cannot reach the cluster directly, so each request takes a fixed path through a relay on
the host. For how the token reaches impd, see [Secrets](../secrets.md). For the tables the path
crosses, see [firewalls](../network/firewalls.md).

## The path

```mermaid
flowchart LR
  G["imp guest"] -->|"HTTPS, placeholder bearer"| B["imp's broker<br>in imp-host"]
  B -->|"real bearer"| R["Connect relay<br>on the host"]
  R -->|"pinned cluster address"| S["Connect Service"]
  S --> C["Connect server"]
```

1. A guest with a grant for Connect sends an HTTPS request to `op-connect.imp.internal`, a name that
   exists only inside imp's broker.
2. The broker swaps the placeholder bearer for the real Connect token, which impd keeps as one of
   its secrets, and forwards the request to the relay's address on Podman's bridge.
3. The relay, a socket-activated proxy on the host, opens a connection to Connect's Service at its
   cluster address.
4. The Service sends the request to the Connect server, which answers from its synced copy of the
   vault.

The relay is one instance of the module that also relays pepys ingest and the boxxy worker Service
([firewalls](../network/firewalls.md#the-narrowing-table)); its unit names, address and port are its
own. The relay exists because imp's forward table drops imp-host's traffic to the cluster's ranges.
The drop holds even after kube-proxy rewrites a destination, so the container can reach neither the
Service, nor a pod, nor a NodePort. The host is not under that rule, so the host dials the Service
for it. systemd holds the relay's socket and starts the proxy on the first connection, so the socket
can bind the host's address on Podman's bridge before Podman's network backend creates the bridge
for imp-host. A NixOS switch never restarts a changed socket unit, so a switch that moves the
relay's address restarts the socket through a unit of its own, and the proxy stops with the socket.

The relay dials the Service by its cluster address, so the Service pins that address, and Pulumi
ignores any later change to it. Recreating the Service at a new address would silently break the
relay until the host's configuration changed to match. The relay also assumes imp-host sits on
Podman's default network, so the host's configuration refuses to build with imp's IPv6 mode on,
which moves imp-host to a bridge of its own.

## What limits a read

- **The token is read-only.** The Connect token can only read, and only the `imp` vault, so Connect
  itself refuses a write or a request for any other vault.
- **The grant is per imp.** The broker adds the token only for an imp that impd granted the Connect
  secret. An ungranted imp can still reach the name, and its requests carry no token.
- **The relay's port is local.** The host's narrowing table admits the relay's port from Podman's
  subnet only, on Podman's bridge. Every container on that bridge can reach it, and each still needs
  the bearer.
- **Pods on the pod network are refused.** A NetworkPolicy selects the Connect pod and admits no
  ingress, so k3s's policy controller, kube-router, refuses every pod-network pod that calls the
  Service. The relay still passes, because kube-router accepts a packet whose source is one of the
  node's own addresses before it applies any policy, and the relay dials from the host. A pod on the
  host's network shares those addresses, so the policy cannot refuse it, and only the bearer token
  stops it.

## Credentials

Connect has two secrets. The server needs its credentials file to sync the vault, and Pulumi reads
that file from 1Password and turns it into the server's Secret. The access token, which the broker
presents, sits in the item `onepassword-connect-token`, and Pulumi writes it into impd's secret
`op-connect` ([imp on the host](../host/imp.md#secrets-and-tokens-in-pulumi)). A token rotation is
therefore an item change and an apply
([the Connect runbook](../../runbooks/onepassword-connect.md)).
