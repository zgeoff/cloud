# The host

`geoffcloud` is an Onidel VM in Melbourne with nested KVM, and NixOS configures the whole of it from
one flake in `nixos/`. The flake pins every input, imp's host module among them, so a commit of this
repo fixes the exact system the host runs, and a switch moves the host from one such system to the
next. NixOS keeps each earlier system as a generation, so a switch is one step to undo.
[imp on the host](./imp.md) covers impd, its container and its pool, and
[firewalls](../network/firewalls.md) covers the host's nftables tables.

## Disks

The VM has two disks with different owners:

- **The root disk** holds NixOS, the pool's key, the host's tailnet identity, its SSH host keys and
  the atc daemon's state. disko lays it out at install. Before a risky change, take an Onidel
  snapshot, which copies it whole.
- **The second disk** holds the ZFS pool `tank`, with impd's dataset and the `tank/cloud` datasets:
  k3s's data directory, the host's secret files and the copies of impd's database. NixOS imports the
  pool and never formats the disk, so a reinstall that rebuilds the root disk leaves every imp and
  the cluster in place. The host keeps the ZFS host ID the pool was created under, so the import
  needs no force. The import finds the disk by partition UUID, because a virtio disk has no serial
  to name it by.

ZFS encrypts every dataset on the pool that holds data, and the host loads the key from the root
disk at boot, so neither disk alone exposes the data
([protection at rest](../secrets.md#protection-at-rest)). The ZFS kernel module must support the
host's kernel, so a NixOS upgrade can wait on ZFS. The reinstall runs `nixos-anywhere`, whose kexec
the VM's Secure Boot blocks, so Secure Boot stays off
([the reinstall runbook](../../runbooks/reinstall-geoffcloud.md)).

### Disk read-ahead

The `disk-read-ahead` module in `nixos/modules/` holds two disks at its default read-ahead, which is
small: the root disk, vda, and the zvol that holds k3s's data, `tank/cloud/rancher`. The host
configuration in `nixos/hosts/geoffcloud/` lists both. Left alone, vda's read-ahead is as large as a
journal window, and the zvol's is larger still: the kernel sets it to twice the optimal I/O size
that ZFS reports for the zvol.

A udev rule sets the value at each add or change event of each disk, and matches the zvol by the
`/dev/zvol/` link that ZFS's own udev rule makes. The rule acts only on a device event, so the
`disk-read-ahead` unit also sets the value at boot and at a switch that adds or changes the unit.
The unit skips a disk that is not there yet: the zvol appears only after the key of `tank/cloud`
loads, and the rule sets it then.

The value matters because of how the kernel serves a page fault in a mapped file. It reads up to the
read-ahead size around the faulting page, and it charges every page it reads to the memory cgroup of
the process that faulted. Alloy and Prometheus fault in mapped files on these disks:

- Alloy ships the host journal to Loki ([observability](../workloads/observability.md)), and reads
  the journal on vda through sd-journal, which maps each journal file in windows. At the derived
  read-ahead, a fault in any of those windows can read the whole window into Alloy's memory cgroup.
- Prometheus maps its TSDB blocks, which sit on the zvol. At the derived read-ahead, each fault
  reads far more than Prometheus needs into its memory cgroup, which evicts the pages its rules read
  next, so each rule evaluation reads its blocks from disk again.

The pool's disk, vdb, keeps the read-ahead the kernel derives, because ZFS does its own prefetch.

## Services

- **Tailscale** joins the host to the tailnet as `tag:cloud` and serves Tailscale SSH, which
  replaces public SSH. OpenSSH runs with keys only, and the cloud firewall keeps its port off the
  internet ([the tailnet](../network/tailnet.md)).
- **k3s** runs as a single-node server with no Traefik and no ServiceLB, because cloudflared is the
  only ingress. Its NodePorts bind to the tailnet's address range only, since kube-proxy routes a
  NodePort through forwarding, which bypasses the input firewall. Pods resolve names through public
  resolvers, because the host resolves through MagicDNS, which a pod cannot reach.
- **imp-host** runs impd and its microVMs in a container under the host's rootful Podman
  ([imp on the host](./imp.md)).
- **The atc daemon** runs as a NixOS service with its own system user, sandboxed by systemd
  ([the atc gateway](../workloads/atc-gateway.md#the-cloud-daemon)).
- **cloudflared** (`cloudflared-impz`) is the connector of the tunnel that carries imp's public MCP
  route to impd's loopback listener
  ([the impd tunnel](../network/public-ingress.md#the-impd-tunnel)).
- **The bridge relays** are socket-activated proxies that carry imp-host's requests to three
  Services in the cluster: 1Password Connect
  ([1Password Connect](../workloads/onepassword-connect.md)), pepys ingest for the sessions'
  telemetry ([pepys](../workloads/pepys.md)) and the boxxy worker Service
  ([boxxy](../workloads/boxxy.md)). One module makes all three
  ([firewalls](../network/firewalls.md#the-narrowing-table)).
- **impd's health probe** is a timer that asks impd's loopback health endpoint and writes the result
  where node-exporter reads it ([observability](../workloads/observability.md)).
- **The cgroup CPU writer** is a service that writes the CPU time of the host's slices and units
  where node-exporter reads it
  ([host CPU by cgroup](../workloads/observability.md#host-cpu-by-cgroup)).
- **The agent image build** is a timer that builds and checks the agent image of each commit on
  `main` that changes it, with an impd token that never leaves the host
  ([the agent image](../workloads/agent-image.md#build-and-check)).

## Build, then switch

A switch runs from a clean checkout of `main` that matches the remote, and it builds before it
touches the host:

1. The switch script takes a `git archive` of the checked commit, so neither an untracked file nor
   an edit made during the run reaches the build.
2. It builds the system in a `nixos/nix` container, with the snapshot mounted read-only and the Nix
   store kept in a Docker volume between runs, so the operator's machine needs no Nix. The
   snapshot's root is the flake's source, because the host config reads the constants it shares with
   infra and the scripts from `packages/topology`, beside `nixos/`. A failed build stops the script,
   and the host sees nothing.
3. It copies the built system's closure to the host over Tailscale SSH.
4. It asks the copied system's dry activation which units the activation would stop or restart. It
   holds the switch when k3s is one of them, because nixie can stay down for minutes after k3s
   restarts. Let that restart through only in a planned k3s window.
5. It points the host's system profile at the built system first, so a reboot after a failed
   activation still boots the new system, and then activates it in a transient systemd unit, so a
   dropped SSH session cannot stop the activation halfway.
6. It fails unless the host runs exactly the built system, and prints any failed unit.

The flake is evaluated once, by the build, so the host activates the exact store path that was built
and checked. Every Nix command runs from the snapshot of the commit. Never switch by hand after a
failed build, or evaluate a second time to switch: either breaks the link between the commit and the
running system. [The switch runbook](../../runbooks/workflows.md#switch-the-host) gives the
commands.

## Checks

The flake holds NixOS checks for its own modules and for the impd database restore. The restore
checks boot a VM that stands in for the host and rehearse the restore script against a stand-in
impd, so the script's failure paths run before it ever runs on the real host. They need KVM.

The checks gate the host switch rather than the merge, because no merge changes the host: only the
switch script does, and an operator runs it by hand. CI builds the checks in the `Main` workflow, on
each push to `main` that changes an input of the checks, every night and on a dispatch. A pull
request starts none, so a break shows after the merge, which never waits for that run. The switch
script refuses a commit unless a green push or scheduled run on `main` covers it: the run checked
that commit, or an ancestor with no input of the checks changed since.

A push run skips the checks when no input of them changed, so a quiet day costs no VM boot.
[The switch runbook](../../runbooks/workflows.md#switch-the-host) gives the commands.

## Checks

The flake holds NixOS checks for its own modules and for the impd database restore. The restore
checks boot a VM that stands in for the host and rehearse the restore script against a stand-in
impd, so the script's failure paths run before it ever runs on the real host. They need KVM.

The checks gate the host switch rather than the merge, because no merge changes the host: only the
switch script does, and an operator runs it by hand. CI builds the checks in the `Main` workflow, on
each push to `main` that changes an input of the checks, every night and on a dispatch. A pull
request starts none, so a break shows after the merge, which never waits for that run. The switch
script refuses a commit unless a green push or scheduled run on `main` covers it: the run checked
that commit, or an ancestor with no input of the checks changed since.

A run skips the build when an earlier green run covers the commit, or when an earlier run built and
passed the same derivations, because Nix builds a derivation to the same result wherever it runs. So
a quiet night costs no VM boot, and a merge whose checks a pull request's run already built costs
none either. [The switch runbook](../../runbooks/workflows.md#check-the-host-before-a-switch) gives
the commands.
