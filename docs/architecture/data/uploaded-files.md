# Uploaded files

The file service at `files.geoff.cloud` records metadata after placing the uploaded bytes. The
service needs both the bytes and the metadata to serve a download. Starting at expiry, the service
rejects new download requests. A sweep removes expired files later. On startup, the service clears
staging and removes placed files without rows.

```mermaid
flowchart LR
    Staged[Staged bytes] -->|Rename the complete file| Placed[Placed bytes]
    Placed -->|Commit the upload row| Recorded[Recorded upload]
    Recorded -->|At or past expiry| Expired[Expired upload]
    Expired -->|Sweep| Removed[Removed upload]
    Staged -->|Startup cleanup| Discarded[Discarded bytes]
    Placed -->|Startup cleanup if the row is missing| Discarded
```

In SQLite, the upload row links the upload ID to its public filename, content details, uploader role
and expiry. The expiry sweep is the service's periodic cleanup of uploads whose expiry has passed.

See [Backup and recovery](backup-and-recovery.md) for how the backup copies rows and bytes and when
to give a restore exclusive access to the volume.

## Publication

Keep staging and placed files on the same filesystem so the service can place the complete file with
a rename. Keep the SQLite database on the same persistent volume to retain both parts of the upload
when the pod is replaced. The service uses the random upload ID for the storage path and the
caller's filename for the download. Commit the row after the rename. Downloads require the committed
row, and the service returns the link after commit.

The service rejects unsafe filenames, oversized uploads and invalid expiry choices before staging
bytes. The free-space check accounts for SQLite and its write-ahead log. Concurrent uploads can each
pass the same check. If the write or move fails, try to remove the staged bytes. If the row insert
fails, try to remove the placed bytes. The service returns `507` when the free-space check refuses
an upload or the upload error handler recognizes a storage-full error.

Before serving requests at startup, the service clears staging and removes placed files without
rows. Keep one service instance on the volume, because startup cleanup could remove another
instance's in-progress upload. During a rolling update, the StatefulSet stops the old replica before
starting its replacement.

## Read access

Anyone with the public URL can download the file while the ID and filename match an unexpired row
and the bytes exist. The service records the content type it detects from the bytes, allows selected
image and video types inline and sends other types as attachments. The service marks successful
responses and `404` responses `no-store` so cached responses cannot hide a change in availability.

The management API's authorization check returns `401` if you omit the bearer token or send an
invalid one. Agent tokens share one uploader role, so an agent can list, inspect or remove uploads
made with any agent token. The service hides the owner's uploads from agents in lists and returns
`404` when an agent tries to inspect or remove one. The owner can manage both roles' uploads.

## Expiry and removal

The service sets the initial expiry at upload and rejects a deadline that is already due. An agent
can set an expiry only up to the service's limit for agents. Only the owner can change a stored
expiry or choose `never`. By default, the service omits uploads from lists at expiry. While the row
exists, callers who can access the row can inspect the upload or list it with `includeExpired`. The
owner can move an expired upload's deadline while the row remains, and downloads resume if the bytes
are still present.

At startup and periodically, the service sweeps uploads with deadlines strictly before the time of
the sweep. Enforce the download deadline even if the sweep has yet to run. The service deletes bytes
before the row during a sweep or explicit removal, so an interruption can leave a row for missing
bytes. Downloads return `404` in that state. The service can finish deleting an expired row in a
later sweep. An explicit removal can delete a row whose bytes are already gone.
