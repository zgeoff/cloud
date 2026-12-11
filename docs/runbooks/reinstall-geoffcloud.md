# Reinstall the geoffcloud root disk

If the system disk needs replacing or you cannot recover NixOS, reinstall from your workstation
with `nixos-anywhere`. The reinstall erases `/dev/vda`. Keep `/dev/vdb` intact so k3s and impd can
reopen their existing state.
If the data disk is gone too, start with [Lose both disks](./lost-disk.md#lose-both-disks). See
[Host storage](../architecture/data/host-storage.md) for what survives the reinstall.

## Before you start

1. Get approval to erase the system disk and agree on downtime. Open the VM's noVNC console in
   Onidel before taking the host offline. Expect to use the console until the installer accepts SSH.
2. Choose a clean checkout with k3s and impd versions compatible with the data on the pool. If you
   can still reach the old host, take an
   [Onidel system disk snapshot](./workflows.md#switch-the-host) and wait until it is available.
   Record the cluster's `kube-system` namespace UID with
   `k3s kubectl get namespace kube-system -o jsonpath='{.metadata.uid}'` and note the guests you
   expect impd to list.
3. To [mint the host key with Pulumi](#mint-the-host-key-with-pulumi), keep the old host reachable
   until you have a fresh `tag:cloud` key.
4. If the old host still runs, take its workloads and guests offline before you boot the installer.
   On the host, stop k3s, imp-host and the pool's import unit, then export `tank`. If the pool is
   busy, stop the processes still using the pool and unmount their filesystems before retrying.
   Expect `zpool export tank` to succeed without force.

   ```bash
   systemctl stop k3s.service imp-host.service zfs-import-tank.service &&
     zpool export tank
   ```

<a id="steps"></a>

## Install NixOS on the system disk

1. [Boot the rescue installer](#boot-the-rescue-installer). Confirm you can reach it as root at the
   VM's public address.
2. Remove the old `geoffcloud` device once it is offline to free its name and address. If the pool
   survives, keep the `imp-host` container's Tailscale device, `imp-geoffcloud`. If you still need a
   host key, mint a single-use, non-ephemeral auth key with `tag:cloud` in the Tailscale admin
   console. Select **Pre-approved** if device approval is enabled.
3. From the checkout root on your workstation, use Bash to stage the host auth key and the ZFS key.
   Use the original ZFS key when the pool survives. Leave impd's credentials on the pool. Create a
   private staging directory outside the checkout.

   ```bash
   staging=$(mktemp -d) &&
     install -d -m 0755 "$staging/var" "$staging/var/lib" &&
     install -d -m 0700 "$staging/var/lib/tailscale" "$staging/var/lib/zfs-keys"
   ```

   If you minted the key in the console, run the block below, paste the key at the prompt and
   press Enter. If you minted the key with Pulumi, use
   [the output command](#mint-the-host-key-with-pulumi).

   ```bash
   (
     umask 077
     read -rsp 'Host auth key: ' geoffcloud_auth_key && printf '\n' &&
       printf '%s' "$geoffcloud_auth_key" > "$staging/var/lib/tailscale/authkey"
   )
   ```

   Stage the ZFS key and check both keys. Expect `Keys staged` only when the auth key is nonempty and
   the ZFS key contains exactly 64 hex characters. If the block fails, fix the input before
   installing.

   ```bash
   test -s "$staging/var/lib/tailscale/authkey" &&
     (
       umask 077
       op read --no-newline op://cloud/zfs-tank-key/password > "$staging/var/lib/zfs-keys/tank.key" &&
         test "$(wc -c < "$staging/var/lib/zfs-keys/tank.key")" -eq 64 &&
         LC_ALL=C grep -Eq '^[0-9A-Fa-f]{64}$' "$staging/var/lib/zfs-keys/tank.key" &&
         chmod 0400 "$staging/var/lib/zfs-keys/tank.key" &&
         echo 'Keys staged'
     )
   ```

4. In the installer, use `lsblk` to identify the disks by size and confirm `/dev/vda` is the system
   disk. Check that the Disko layout in `nixos/hosts/geoffcloud/disko.nix` targets only that disk.
   The next command erases `/dev/vda`. After you see `Keys staged`, run the command from the
   checkout root in the shell where you set `staging`. Expect the VM to stay in the installer after
   the install succeeds.

   ```bash
   nix run github:nix-community/nixos-anywhere -- \
     --flake '.?dir=nixos#geoffcloud' \
     --phases disko,install \
     --extra-files "$staging" \
     root@104.250.100.18
   ```

5. Shut down the installer from noVNC. Detach the ISO in Onidel and boot from disk. Expect a new
   `geoffcloud` device with `tag:cloud`. If the device fails to join, return to the rescue installer
   through noVNC and check the installed network settings and staged key. Once you can reach the
   replacement host, remove the two local staging files and their directory.
6. [Restore the host's tailnet address](./leak-response.md#keep-the-tailnet-addresses). If SSH
   reports a changed host key, verify the replacement identity before clearing the old entry. Run
   `systemctl --failed` on the host and restart services that could not bind to the address. Expect
   `ssh root@geoffcloud` to work over the tailnet. If both disks were lost, continue with
   [the data disk recovery](./lost-disk.md#lose-vdb).

## Check the surviving cluster and pool

1. Run these checks as root on `geoffcloud`. Expect `tank` online, both keys `available`, a
   filesystem mounted at `/var/lib/rancher` and the imp-host credentials mounted from
   `tank/cloud/host-secrets`. If either key fails to load, use
   [the unlock procedure](./tank-cloud.md#if-the-key-fails-to-load-at-boot).

   ```bash
   zpool status tank
   zfs get -H -o name,value keystatus tank/cloud tank/imp
   findmnt --mountpoint /var/lib/rancher
   findmnt --mountpoint /var/lib/imp-host/secrets
   ```

2. Run `k3s kubectl get nodes` to confirm the k3s node is `Ready`. If you recorded the `kube-system`
   namespace UID, compare it with the current UID. Check that a known workload can read its existing
   data. From the checkout root, use the kubeconfig in 1Password to check the namespace UID. Expect
   the same UID as on the host. If the CA or datastore is missing from the mounted volume, stop and
   diagnose the data loss before
   [rebuilding the cluster](./restore-geoff-cloud.md#5-rebuild-the-cluster).

   ```bash
   op run --env-file=.env -- bash -c '
     kubectl --kubeconfig=/dev/stdin get namespace kube-system -o jsonpath="{.metadata.uid}" \
       <<< "$K3S_KUBECONFIG"
   '
   ```

3. Run `podman exec imp-host impz ls` on the host. Expect the existing guests and the same
   `imp-geoffcloud` device in Tailscale. If a token is missing from the mounted secrets, reinstall
   the [imp DNS token](./workflows.md#rotate-a-credential) or
   [impd tunnel token](./workflows.md#install-impds-tunnel-token) as needed.
4. If you detached `edge`, follow [Apply by hand](./workflows.md#apply-by-hand) to reattach it.
   Expect the initial drift check to report only the detachment and the refresh preview to show only
   the reattachment. Include `--refresh` in the apply. Expect SSH over the tailnet after
   reattachment and no remaining drift.
5. Run the [post-restore checks](./restore-geoff-cloud.md#after-any-restore). Expect a healthy impd
   API, current monitoring data and no changes in a refresh preview.

<a id="if-kexec-still-fails"></a>

## Boot the rescue installer

1. Disable Secure Boot for the VM in Onidel. Register the 64-bit Intel/AMD
   [NixOS minimal installer ISO](https://nixos.org/download/#minimal-iso-image) by URL with
   `POST /isos`. Wait for the download to reach 100 percent, then attach the ISO and boot it from
   the VM's noVNC console. Expect the installer prompt.
2. In noVNC, use `ip -br link` to find the installer interface. Replace `<interface>` below with the
   interface name. Use the static address and route from the Onidel host configuration. Expect
   outbound network access from the installer.

   ```bash
   sudo ip link set <interface> up
   sudo ip addr add 104.250.100.18/24 dev <interface>
   sudo ip route add default via 104.250.100.1
   printf '%s\n' 'nameserver 1.1.1.1' | sudo tee /etc/resolv.conf
   ```

3. Put your public key in the installer's `/root/.ssh/authorized_keys` and start `sshd`. If `edge`
   blocks public SSH, detach the group in Onidel for the install. Verify the installer's SSH host
   key against the console before replacing the cached entry on your workstation. Expect
   `ssh root@104.250.100.18` to open the installer.

## Mint the host key with Pulumi

1. While Pulumi can still reach the host and cluster, follow
   [Apply by hand](./workflows.md#apply-by-hand). Pass this argument to both the preview and apply.
   Expect only the host auth key replacement in the plan.

   ```text
   --replace 'urn:pulumi:prod::geoff-cloud::tailscale:index/tailnetKey:TailnetKey::geoffcloud-host'
   ```

2. After you create the staging directory, save the key there without printing it. Expect a nonempty
   auth key file with mode `0600`.

   ```bash
   (
     umask 077
     (cd infra && op run --env-file=../.env -- pulumi stack output --stack prod --show-secrets hostAuthKey) \
       > "$staging/var/lib/tailscale/authkey"
   )
   ```
