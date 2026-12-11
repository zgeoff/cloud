# Pull request previews

GitHub tells the preview service which commit a pull request wants to run. The service can post a stable tailnet link after recording a head, and a push can change what the next visit builds without starting a guest. The preview service tracks the built commit separately from the head, and impd tracks whether the guest is running or asleep. The owner can reopen the same link after sleep. On close, the service ends the link before it cleans up the guest.

```mermaid
flowchart LR
    GitHub -->|Signed webhook| Webhook[Webhook listener]
    Webhook -->|Record head or close| Store[(Preview record)]
    Webhook -->|Post or edit| Comment[Pull request comment]
    Comment -->|Owner opens tailnet link| Link[Link listener]
    Store -->|Head and built commit| Link
    Link -->|Boot or wake| Impd[impd]
    Impd -->|Start or restore| Guest[Preview guest]
    Link -->|Redirect| Proxy[Wake proxy]
    Proxy -->|App traffic| Guest
    Sweep[Idle sweep] -->|Sleep| Impd
    Webhook -->|Destroy existing guest on close| Impd
```

A preview guest is the imp microVM that runs a pull request's Compose stack. Impd manages the guest, and its wake proxy serves the app at the guest's own hostname. A slot is one place the preview service budgets for a running guest.

[Traffic](../network/traffic.md) covers how GitHub reaches the webhook and how the owner reaches the guest over the tailnet. [Guest images](../deployment/guest-images.md) covers how the boot image reaches impd.

## Webhook and preview record

Keep the public `POST /webhook` on its own listener. The service returns `401` for an unsigned or altered delivery before parsing the body. A signed delivery can change a preview if it carries a supported pull request action, names a repository admitted by `PREVIEW_REPOS`, and comes from a head in that same repository. An unsupported action is a no-op. A supported action needs a valid pull request number and full head SHA to reach the record. Treat a deleted fork as a fork, since fork code could make authenticated GitHub calls through the broker.

The preview service checks for `preview/compose.yaml` at the delivered commit before recording an open, reopen or push. A missing file leaves any existing record as it was. A failed lookup, such as a refusal to issue an installation token, stops the update and leaves the recorded head in place. The service queues event handling after verification and parsing, so a slow GitHub read cannot let a later queued push overtake an earlier one. The queue preserves the order in which verified events enter it, even if GitHub delivers them out of order.

The preview service stores one SQLite record per repository and pull request number. The comment points to `/<account>/<repo>/<number>`, and the service edits a comment when it finds both its App's author and `<!-- cloud-preview -->`. Keep both checks so another commenter cannot claim the preview comment by copying the marker. The record can advance even if posting the comment fails, so keep comment publication safe to repeat.

## Link and build

The link listener treats a ready preview as current when its built commit matches the recorded head. A first visit, a changed head or a missing guest can trigger a build. Move the record to `booting` before starting work in the background so concurrent visits share the boot. A boot runs for the commit it started with. A successful build records that commit while the record is `booting`, so the next visit can rebuild if the head differs. If a build fails while the record is `booting` and the head has moved, the preview waits for the next visit.

The boot reads the Compose contract at the same commit that it checks out. The webhook checks that the file exists, so an invalid `x-preview.port` or `x-preview.health` can fail the boot after the comment is already up. Reject an invalid contract before taking a guest slot. During a rebuild, the service can reuse the guest and its hostname and tries to tear down the old stack and volumes before checkout if it finds the old Compose file. Keep the guest's HTTP port in step with that commit and probe through the wake proxy before marking the build ready. The probe accepts `2xx` and `3xx` responses without following redirects. An app bound to guest loopback can pass a local check and still fail at the proxy, which connects to the guest's address.

Apply the public egress policy when creating a guest and refresh it before the preview service reuses one. Guest code can reach public destinations directly, and the broker makes the granted calls that need credentials. Reconcile grants before running the build and require the broker when grants are configured, so the build cannot run without the proxy and CA it expects. [Identity and credentials](../network/identity-and-credentials.md) covers the broker. [Model spend](./model-spend.md) covers the per-preview model route.

For a failed preview, the plain link shows the failure and `?retry=1` requests another boot. The boot page refreshes the plain link, so a retry that leaves the record `failed` stops there. A push that records a different head clears the earlier failure. At startup, the service marks records still in `booting` as failed because the work ran in the process that stopped.

## Slots and sleep

The preview service uses one lock for builds, the ready link's wake path and the idle sweep. Keep the lock through the build and probe, since guest commands during a build could wake a guest that another operation just put to sleep. Bound the build command and health checks so a stuck stack releases its turn. While a boot is pending, a visit to a current ready preview gets a waiting page that reloads the link.

Before a build or a ready link's wake or redirect, the service tries to make space by sleeping the least recently used running guests that its impd token can see. The opening guest gets a place in the count and stays out of the eviction candidates. If impd refuses a sleep, such as for a guest under a lease, the service logs the refusal and continues. The slot count is a target. A request that goes straight to the wake proxy skips the link listener's slot and head checks. Impd still decides whether a guest can start with the memory available. See [Guest memory](./guest-memory.md).

The idle sweep reads guest state and use from impd. Use the last request through the wake proxy when impd reports it, including the build's health probe, so a busy stack can sleep when nobody calls it. The service falls back to impd's broader activity timestamp when request time is absent. Slot eviction and idle sleep preserve the preview record and guest, so a preview can be ready for its head while the guest sleeps.

If the service finds a running guest for a current preview, it can redirect to it. If the service finds the guest asleep, it wakes the guest and checks the app through the proxy before it can redirect. A wake can restore the running stack from memory. If the stack fails to answer in time after a wake, the service requests another build so it can start a fresh stack after a cold wake. If impd refuses the wake, the link request fails at that point.

## Close

Mark the preview `ended` before removing the guest so a late boot result cannot overwrite the ended record. Keep the ended record even if the close arrives before the first open or push delivery. A late push then leaves the link ended, and an admitted reopen with the Compose file can bring it back. The link answers `410` while the record is ended.

The service derives the guest name from the repository and pull request number, so it can remove a guest even if it has lost the record. After successful setup, the boot attempts to remove the guest if the record has left `booting`. Keep that check as well as the conditional phase write. One can remove a guest created after close and the other protects the ended record from a late result.

Cleanup can fail after the record is already ended. On a repeated close, the service retries guest cleanup and proceeds to model spend cleanup if guest cleanup succeeds. After successful cleanup, the service attempts to update the comment for a preview it knew before the close that ended it. Successful cleanup of an enabled counting proxy removes its count so a reopened pull request starts from zero.
