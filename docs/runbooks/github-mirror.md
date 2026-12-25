# Run the GitHub mirror

Get a repo back from `geoffcloud-home`, the server at the owner's home, or check that its mirror of
your GitHub repos is current. Each hour the server copies every repo that `zgeoff` owns, apart from
forks and archived repos. The copy is git data alone, with no issues, releases or website. You need
the agent key at `~/.ssh/zgeoff-agent`, loaded in your SSH agent.

The mirror never deletes a repo. A repo that you archive, rename or delete on GitHub keeps its last
copy, which may then be the only one. When a new repo takes the name of a mirrored one, the earlier
copy moves to `/var/lib/github-mirror/.replaced` on the server. The server also takes a snapshot of
the mirrors each day and keeps 31, so for 30 days or more you can get back what a force-push or a
deleted branch removed. A commit that came and went between two snapshots is in neither.

The mirrors sit on `bulk`, one hard drive with no mirror and no encryption. Whoever takes the drive
can read the private repos.

## Stage the App's key

The server reads GitHub with a read-only GitHub App that is installed on all your repos. Stage its
key after you first switch to a system with the mirror, and after each reinstall.

A reinstall can give the mirror's user a new ID, and the runs then fail on the mirrors it no longer
owns. After a reinstall, run this on the server first:

```bash
chown -R github-mirror:github-mirror /var/lib/github-mirror
```

1. On your machine, copy the key to the server.

   ```bash
   set -o pipefail
   op item get home-git-mirror-github-app --vault cloud --format json |
     jq -e '[.fields[] | {(.label): .value}] | add | {client_id, installation_id, private_key}
       | select(all(.[]; . != null and . != ""))' |
     ssh root@geoffcloud-home '
       umask 077; cd /var/lib/github-mirror-secrets &&
       cat > github-app.new && test -s github-app.new && mv github-app.new github-app.json'
   ```

2. On the server, start a run. The first one clones every repo, so it takes the longest.

   ```bash
   systemctl start github-mirror
   ```

   Expect the command to return with no error.

## Check a run

1. On the server, read when the last run with no failure finished.

   ```bash
   date -d "@$(cat /var/lib/github-mirror/last-success)"
   ```

   Expect a time in the last two hours. You get no alert when it is older, so check it yourself.

2. When the time is older, read the last run.

   ```bash
   systemctl status github-mirror
   journalctl -u github-mirror -n 100
   ```

   In the log, find each repo that failed. When the run was skipped for `ConditionPathExists`, the
   server has no key, so [stage it](#stage-the-apps-key). When a dependency failed, `bulk` or its
   dataset is missing, so check `zpool status bulk`.

When one mirror keeps failing `git fsck`, rename it from `<repo>.git` to `<repo>.git.bad`, so the
runs leave it alone. When its repo is still on GitHub, the next run clones it again. When the repo
is gone from GitHub, get the mirror back [from a snapshot](#undo-a-force-push-or-a-deleted-branch).

## Get a repo back

1. On your machine, clone the mirror.

   ```bash
   git clone --mirror root@geoffcloud-home:/var/lib/github-mirror/zgeoff/<repo>.git
   ```

2. Push every ref but the pull request ones to a new, empty remote. GitHub refuses a push of pull
   request refs, so `git push --mirror` fails there.

   ```bash
   git -C <repo>.git push <new_remote_url> 'refs/*:refs/*' '^refs/pull/*'
   ```

## Undo a force-push or a deleted branch

1. On the server, list the snapshots.

   ```bash
   zfs list -t snapshot bulk/github-mirror
   ```

2. On your machine, clone the mirror as it was in a snapshot from before the loss. Then push the
   branch back from that clone.

   ```bash
   git clone --mirror \
     root@geoffcloud-home:/var/lib/github-mirror/.zfs/snapshot/<snapshot_name>/zgeoff/<repo>.git
   ```

   `<snapshot_name>` is the part after the `@`, such as `github-mirror-2026-01-31`.
