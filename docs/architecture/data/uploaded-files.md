# Uploaded files

The file service at `files.geoff.cloud` records metadata after placing the uploaded bytes. A download needs both the bytes and the metadata. The service rejects new download requests at expiry, and a sweep removes expired files later. On startup, the service clears staging and removes placed files without rows.

```mermaid
flowchart LR
    Staged[Staged bytes] -->|Rename the complete file| Placed[Placed bytes]
    Placed -->|Commit the upload row| Recorded[Recorded upload]
    Recorded -->|At or past expiry| Expired[Expired upload]
    Expired -->|Sweep| Removed[Removed upload]
    Staged -->|Startup cleanup| Discarded[Discarded bytes]
    Placed -->|Startup cleanup if the row is missing| Discarded
```

The upload row is the SQLite record that binds an upload ID to its public filename, content details, uploader role and expiry. The expiry sweep is the service's periodic cleanup of uploads whose expiry has passed.

[Backup and recovery](backup-and-recovery.md) covers how the backup copies rows and bytes and when a restore needs exclusive access to the volume.

## Publication

Keep staging and placed files on the same filesystem so the service can place the complete file with a rename. Keep the SQLite database on the same persistent volume so a pod replacement keeps both parts of the upload. The service stores bytes by random upload ID, so the caller's filename names the download without choosing a storage path. Commit the row after the rename succeeds so a new row points to complete bytes when the service returns the link.

The service rejects unsafe filenames, oversized uploads and invalid expiry choices before staging bytes. The free-space check accounts for SQLite and its write-ahead log, but concurrent uploads can pass the same check. Preserve cleanup on failure at both stages. The service tries to remove staged bytes on a failed write or move and placed bytes on a failed row insert. The service returns `507` when the free-space check refuses an upload or the upload error handler recognizes a storage-full error.

Startup clears staging and removes placed files without rows before serving requests. Keep one service instance on the volume, because startup cleanup could remove another instance's in-progress upload. During a rolling update, the StatefulSet stops the old replica before starting its replacement.

## Read access

Anyone with the public URL can download the file while the ID and filename match an unexpired row and the bytes exist. The service records the content type it detects from the bytes, allows selected image and video types inline and sends other types as attachments. It marks successful responses and `404`s `no-store` to keep caches from masking a change in availability.

The management API's authorization check returns `401` without a valid bearer token. Agent tokens share one uploader role, so an agent can list, inspect or remove uploads made with any agent token. The service hides the owner's uploads from agents in lists and returns `404` when an agent tries to inspect or remove one. The owner can manage both roles' uploads.

## Expiry and removal

The service sets the initial expiry at upload and rejects a deadline that is already due. An agent can set expiry up to 30 days out. Only the owner can change a stored expiry or choose `never`. Default lists omit uploads at the deadline, but callers with access to the row can still inspect it or list it with `includeExpired` while it remains. The owner can move an expired upload's deadline while the row remains, and downloads resume if the bytes are still present.

The sweep runs at startup and periodically, and selects deadlines strictly before its current time. Keep that cleanup separate from the read deadline, which applies even if the sweep has yet to run. The sweep and explicit removal delete bytes before the row, so an interruption can leave metadata for missing bytes. Downloads return `404` in that state. A later sweep can finish removing an expired row, and an explicit removal can finish removing a row even when the bytes are already gone.
