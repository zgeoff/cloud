# Go back to the Onidel VM

The Onidel VM that ran geoff.cloud before the OVH server stays on as the way back until the owner
cancels its plan. The flake builds its system as `geoffcloud-onidel`, and `ssh root@geoffcloud-old`
reaches it. It runs no service until a reboot. Its `tank` is exported, and holds the data as it was
at 20:39 Melbourne time on 24 December 2026. The names of its ZFS key file and its Tailscale state
end in `.moved`. A reboot imports `tank`, but without the key the encrypted data stays locked, so
k3s, impd, atc and the other services that need it stay stopped. The git mirror does start, because
its dataset isn't encrypted, and fetches public repositories into that dataset alone. The host's own
timers run too, and none of them writes to the encrypted data. A reboot ends `geoffcloud-old`, and
then only Onidel's console reaches the VM.

Go back only for a loss that nothing on the server or in the backups covers, because you lose every
write since that time. Ask the owner first: "May I go back to the Onidel VM's data? Everything
written since the move is lost." Two hosts must never run the services or hold the server's tailnet
identity at once. These steps are untested.

1. Stop every switch. Disable the `Host` workflow, which switches the server, and the `Main`
   workflow, which applies to it. Wait until neither has an unfinished run, and check that no switch
   runs on the server. Never run `bun run ops:switch-host` from `main` while the VM holds that
   identity, because that installs the OVH server's boot setup on it.

   ```bash
   gh workflow disable host.yml -R zgeoff/cloud
   gh workflow disable main.yml -R zgeoff/cloud
   gh run list -R zgeoff/cloud --workflow host.yml --limit 200 --json status,displayTitle --jq '.[] | select(.status != "completed")'
   gh run list -R zgeoff/cloud --workflow main.yml --limit 200 --json status,displayTitle --jq '.[] | select(.status != "completed")'
   bun run ops:host -- 'systemctl is-active switch-geoffcloud switch-by-hand'
   ```

   Expect no run in the list, and `inactive` twice.

2. When the OVH server still answers, take its key and identity away and power it off. Go on to step
   3 when it doesn't answer.

   ```bash
   ssh root@geoffcloud-ovh 'systemctl stop imp-host k3s kubepods.slice; k3s-killall.sh > /dev/null 2>&1
     systemctl stop atc-daemon cloudflared-impz git-mirror-daemon git-mirror
     mv /var/lib/zfs-keys/tank.key /var/lib/zfs-keys/tank.key.back
     systemd-run --setenv=PATH="$PATH" --on-active=3 sh -c "systemctl stop tailscaled; mv /var/lib/tailscale /var/lib/tailscale.back; systemctl poweroff"'
   ```

3. Have the owner open the server's remote console (IPMI) in the OVH control panel, power the server
   off there if it is on, and confirm that it is off. **Don't go on without that.** A server that
   doesn't answer a ping can still run the services.

4. On the VM, put the tailnet identity back. Run this in Onidel's console, because it ends
   `geoffcloud-old`.

   ```bash
   systemctl stop tailscaled-old
   systemctl stop tailscaled && ! pgrep tailscaled &&
     if [ -e /var/lib/tailscale.moved ]; then
       { [ ! -e /var/lib/tailscale ] || mv -T /var/lib/tailscale /var/lib/tailscale.unused; } &&
         mv -T /var/lib/tailscale.moved /var/lib/tailscale
     fi && systemctl start tailscaled && tailscale ip -4
   ```

   After a reboot, the first command finds no such unit, which is harmless. Expect `100.69.47.33`
   and no process ID. **Don't start a service while it prints anything else.**

5. Import the pool and start the services. You can run both this step and step 4 again after a
   failure. nixie's sign-in to a ChatGPT plan changes at each refresh, so the owner may have to sign
   in again.

   ```bash
   key=/var/lib/zfs-keys/tank.key
   { [ -e "$key" ] || mv -T "$key.moved" "$key"; } &&
     { zpool list tank > /dev/null 2>&1 || zpool import -N tank; } &&
     systemctl reset-failed && systemctl restart tank-cloud-key imp-dataset-key &&
     systemctl start tank-cloud.target imp-host k3s multi-user.target timers.target &&
     systemctl start atc-daemon cloudflared-impz
   k3s kubectl -n nixie scale statefulset nixie --replicas=1
   ```

   Expect a Ready node in `k3s kubectl get node`, and no failed unit in `systemctl --failed`.

6. In a pull request, make `geoffcloud` in `nixos/flake.nix` the Onidel hardware again, and `host`
   in `packages/topology/constants.json` the VM's addresses. Move `deployed/host` to the commit that
   the VM records, merge, and enable the workflow. Then run
   [the final checks](./restore-geoff-cloud.md#after-any-restore).
