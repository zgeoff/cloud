# Back up Pepys

Before the first backup or after Garage loses its metadata, import the backup key and grant it read access to each source bucket. If the key is in place, follow [Back up now](#back-up-now). The backup job copies objects from Garage to Cloudflare R2. See [what the Pepys backup copies](../architecture/data/backup-and-recovery.md#pepys-event-objects).

## Give the backup its Garage key

1. Open `pepys-garage-backup` in the 1Password vaults `cloud` and `cloud-deploy`. Keep the same `access-key-id` and `secret-access-key` in both. If one item is missing, copy the existing item into the other vault. If neither exists on first setup, create one key pair and store it in both vaults. Use `GK` followed by 24 random hex digits for the ID and 64 random hex digits for the secret. Store the secret in a concealed field. If the two items differ, identify which key the backup uses before you import it.

2. Import the key from `cloud` in Bash. Send the secret on stdin because the host logs the SSH command line.

   ```bash
   (
     set +x
     set -eo pipefail
     key_id=$(op read op://cloud/pepys-garage-backup/access-key-id)
     key_secret=$(op read op://cloud/pepys-garage-backup/secret-access-key)
     printf '%s\n' "$key_id" "$key_secret" |
       jq -Rs 'split("\n") | {accessKeyId: .[0], secretAccessKey: .[1], name: "pepys-backup"}' |
       ssh root@geoffcloud k3s kubectl -n pepys exec -i pepys-garage-0 -c garage -- \
         /garage json-api ImportKey - |
       jq -e '.name == "pepys-backup"'
   )
   ```

   Expect `true`. If Garage reports `KeyAlreadyExists`, continue only if Garage has an active key with that ID named `pepys-backup`.

3. Grant the key read access to each bucket under `pepysWorkloads.backup.buckets` in [the backup configuration](../../infra/shared/pepys-workloads.ts). Run the command once per bucket, replacing `facts` with the bucket name.

   ```sh
   ssh root@geoffcloud k3s kubectl -n pepys exec pepys-garage-0 -c garage -- \
     /garage bucket allow --read facts --key pepys-backup
   ```

   Check that the table shows only `R` for `pepys-backup` on each bucket.

4. On first setup or after a key change, deploy before backing up. Set every `PEPYS_BACKUP_*` and `PEPYS_R2_*` variable listed in the root [`.env`](../../.env). Follow the [production apply runbook](./prod-apply.md). Manual applies read the key from `cloud`. The release job reads it from `cloud-deploy`. Expect a `pepys-backup` CronJob in the `pepys` namespace that uses the imported key.

5. [Run the backup](#back-up-now) to check that the deployed job can copy every bucket.

## Back up now

1. Start a Job from the deployed CronJob.

   ```sh
   job="pepys-backup-manual-$(date +%s)"
   ssh root@geoffcloud k3s kubectl -n pepys create job --from=cronjob/pepys-backup "$job"
   ```

   Expect Kubernetes to create the Job with the name in `$job`.

2. Follow the log and check the Job status in the same shell.

   ```sh
   ssh root@geoffcloud k3s kubectl -n pepys logs -f "job/$job"
   ssh root@geoffcloud k3s kubectl -n pepys get job "$job"
   ```

   Expect the Job status to show `Complete` and the log to include one `copied <bucket>` line per bucket. If Garage denies access, check the key and bucket grants under [Give the backup its Garage key](#give-the-backup-its-garage-key).
