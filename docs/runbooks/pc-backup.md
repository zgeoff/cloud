# Run the PC's backups

Check the PC's backups on `geoffcloud-home`, get files back from them, or prune them. The server
holds one restic repository at `/var/lib/pc-backup/repo`, with a snapshot of the listed folders for
each backup that the PC made. The PC encrypts each snapshot before it sends it, so a backup never
puts the password on the server. You need it there only to [prune](#prune-the-repository). The
password is in 1Password, in the item `pc-backup-restic` of the `cloud` vault.

With the PC's key, you can add snapshots and read them, but you can't remove one. Someone who steals
the key can also add snapshots that look new, and the older ones stay. The repository sits on
`bulk`, one hard drive with no mirror. If that drive fails, you lose the history, and the PC still
has its files. The server raises no alert when the backups stop. See
[the PC's backups](../architecture/data/backup-and-recovery.md#the-pcs-backups) for how the PC
reaches the repository.

## Connect to the repository

On the PC, set `restic` to reach the repository with the backup key. Set both variables before you
run a command below that uses `$restic_ssh`. Use port 2222, because Tailscale SSH answers on port 22
and ignores the backup key. restic asks for the password.

```bash
export RESTIC_REPOSITORY=rclone:repo
restic_ssh="ssh -p 2222 -i '<backup_key_file>' pc-backup@geoffcloud-home"
```

The server gives the backup key one SSH session at a time. While one backup or restore runs over
that key, a second command with it waits for 30 seconds, then fails with
`another session has the repository`.

The server runs rclone on the repository whatever the SSH connection asks for, so the name after
`rclone:` has no effect. When the repository holds nothing yet, make it once with
`restic -o rclone.program="$restic_ssh" init`.

## Check the newest snapshot

1. On the PC, list the newest snapshot of each folder set.

   ```bash
   restic -o rclone.program="$restic_ssh" snapshots --latest 1
   ```

   Expect the time of the last backup. A snapshot that you didn't make can be a sign that the key is
   stolen.

## Restore a file on the PC

1. On the PC, restore the file into an empty folder.

   ```bash
   restic -o rclone.program="$restic_ssh" restore <snapshot_id> \
     --include '<file_path>' --target '<empty_folder>'
   ```

   Expect the file under `<empty_folder>`, at its full path.

## Restore when the PC is lost

You need the password and a machine with restic. With a copy of the backup key, follow
[Connect to the repository](#connect-to-the-repository) and
[Restore a file on the PC](#restore-a-file-on-the-pc) from that machine. Leave out `--include` to
get every file back.

Without the backup key, read the repository as root with the agent key at `~/.ssh/zgeoff-agent`,
loaded in your SSH agent.

1. List the snapshots over SFTP, and pick one.

   ```bash
   restic -r sftp:root@geoffcloud-home:/var/lib/pc-backup/repo --no-lock snapshots
   ```

   Expect the ID and the time of each snapshot.

2. Restore that snapshot.

   ```bash
   restic -r sftp:root@geoffcloud-home:/var/lib/pc-backup/repo --no-lock \
     restore <snapshot_id> --target '<empty_folder>'
   ```

Keep `--no-lock` on both commands. Without it, a command that is cut off can leave a lock file of
root's that stops the next backup.

## Prune the repository

Nothing on the server removes a snapshot, and the dataset's quota bounds the space. Run restic on
the server as the `pc-backup` user. restic run as root leaves files that the PC's backups can't
read.

1. On the server, as root, read the snapshots.

   ```bash
   runuser -u pc-backup -- restic --no-cache -r /var/lib/pc-backup/repo snapshots
   ```

   Type the password at restic's prompt. Never put it on a command line.

2. Wait for any restore over SFTP to end, because it takes no lock and a prune can remove files that
   it still needs. A forgotten snapshot can't be brought back, so ask the owner: "May I delete PC
   backup snapshot `<snapshot_id>`? The files that only it holds are lost." Then forget the
   snapshots that the owner agreed to, and free their space.

   ```bash
   runuser -u pc-backup -- restic --no-cache -r /var/lib/pc-backup/repo forget <snapshot_id> --prune
   ```

   Name each snapshot by its ID. Someone with a stolen key can add snapshots with any date, so you
   can lose your own if you forget snapshots by age or count.

When the dataset is full, the PC's backups fail, and a prune can fail too, because it writes before
it frees space. Raise the quota first with `zfs set quota=<size> bulk/pc-backup`. The server sets
the quota back at its next start.

## After a reinstall

After you reinstall the server, make the `pc-backup` user the owner of the repository again. A
reinstall can give that user a new ID, and the backups fail while it doesn't own the repository. Run
this on the server:

```bash
chown -R pc-backup:pc-backup /var/lib/pc-backup/repo
```
