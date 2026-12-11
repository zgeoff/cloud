# Pull request previews

The preview service gets the pull request's head commit from GitHub and can post a stable tailnet link after recording it. On a push, the service can update the head for the next visit without starting a guest. The preview service tracks the built commit separately from the head, and impd tracks whether the guest is running or asleep. The owner can reopen the same link after sleep. When the pull request closes, the service ends the link before it cleans up the guest.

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

A preview guest is the imp microVM that runs a pull request's Compose stack. Impd manages the guest, and its wake proxy serves the app at the guest's own hostname. Each slot in the preview service's budget is room for one running guest.

See how GitHub reaches the webhook and the owner reaches the guest over the tailnet in [Traffic](../network/traffic.md). See how impd gets the boot image in [Guest images](../deployment/guest-images.md).

## Webhook and preview record

Keep the public `POST /webhook` on its own listener. The service returns `401` for an unsigned or altered delivery before parsing the body. The service accepts a signed delivery for a supported pull request action only if `PREVIEW_REPOS` allows the repository and the head is in that same repository. The service ignores unsupported actions. Require a valid pull request number and full head SHA before a supported action can reach the record. Treat a deleted fork as a fork because fork code could make authenticated GitHub calls through the broker.

The preview service checks for `preview/compose.yaml` at the delivered commit before recording an open, reopen or push. If the file is missing or the lookup fails, the service leaves any existing record alone. The lookup can fail if GitHub refuses to issue an installation token. Queue events after verification and parsing, then handle them in the order they enter the queue. That order holds even if GitHub delivers events out of order or a slow GitHub read delays an earlier push.

The preview service stores one SQLite record per repository and pull request number. In the comment, the service links to `/<account>/<repo>/<number>`. Before editing a comment, check that the App wrote it and that it contains `<!-- cloud-preview -->`. Keep both checks so another commenter cannot claim the preview comment by copying the marker. Keep comment posting safe to repeat because the service can update the record even if posting fails.

## Link and build

The link listener treats a ready preview as current when its built commit matches the recorded head. The listener can start a build on a first visit, after a head change or when the guest is missing. Move the record to `booting` before starting work in the background so concurrent visits share the boot. Keep each boot on the commit it started with. On success, save that commit while the record is `booting` so the listener can rebuild on the next visit if the head differs. If the build fails while the record is `booting` and the head has moved, wait for the next visit.

Read the Compose contract from the commit you check out. The webhook listener only checks whether the file exists, so the boot can fail on an invalid `x-preview.port` or `x-preview.health` after the service posts the comment. Reject an invalid contract before taking a guest slot. During a rebuild, the service can reuse the guest and its hostname. If the service finds the old Compose file, it tries to tear down the old stack and volumes before checkout. Match the guest's HTTP port to the build commit and probe through the wake proxy before marking the build ready. The probe accepts `2xx` and `3xx` responses without following redirects. An app bound to guest loopback can pass a local check and still fail at the proxy, which connects to the guest's address.

Apply the public egress policy when creating a guest and refresh it before the preview service reuses one. Guest code can reach public destinations directly, and the broker makes the granted calls that need credentials. Reconcile grants before running the build. When grants are configured, require the broker so the build has the proxy and CA it expects. See the broker in [Identity and credentials](../network/identity-and-credentials.md) and the per-preview model route in [Model spend](./model-spend.md).

Open the plain link to see the failure, or add `?retry=1` to request another boot. The boot page reloads the plain link, so a retry that leaves the record `failed` stops there. The service clears the earlier failure when it records a different head on a push. At startup, the service marks records still in `booting` as failed because the work ran in the process that stopped.

## Slots and sleep

The preview service uses one lock for builds, wakes through ready links and the idle sweep. Keep the lock through the build and probe, since guest commands during a build could wake a guest that another operation just put to sleep. Set time limits on the build command and health checks so a stuck stack cannot hold the lock indefinitely. If you visit a current ready preview while a boot is pending, you get a waiting page that reloads the link.

The service tries to free slots before a build and before waking or redirecting from a ready link. It puts running guests that its impd token can see to sleep, starting with the least recently used. Include the guest you are opening in the slot count and skip it when choosing guests to put to sleep. If impd refuses a sleep, such as for a guest under a lease, the service logs the refusal and continues. The slot count is a target. If you go straight to the wake proxy, you skip the link listener's slot and head checks. Impd still decides whether a guest can start with the memory available. See [Guest memory](./guest-memory.md).

During the idle sweep, the service reads guest state and activity from impd. When impd reports the time of the last request through the wake proxy, use that time so a busy stack can sleep when nobody calls it. Count the build's health probe as a request. The service falls back to impd's broader activity timestamp when request time is absent. Keep the preview record and guest when freeing a slot or putting an idle guest to sleep, so the preview can stay ready for its head while the guest sleeps.

If the guest for a current preview is running, the service can redirect to it. If the guest is asleep, wake it and check the app through the proxy before redirecting. Impd can restore the running stack from memory when it wakes the guest. If the stack fails to answer in time after a wake, request another build to start a fresh stack after a cold wake. If impd refuses the wake, fail the link request at that point.

## Close

Mark the preview `ended` before removing the guest so a late boot result cannot overwrite the ended record. Keep the ended record even if the close arrives before the first open or push delivery. Keep the link ended on a late push. The service can restore the link when it accepts a reopen with the Compose file. The service returns `410` at the link while the record is ended.

Derive the guest name from the repository and pull request number so you can remove the guest even if the service has lost the record. After guest setup succeeds, try to remove the guest if the record has left `booting`, because the close may have missed the guest. Save the boot result only while the record is still `booting`, so a late result leaves an ended record intact.

The service can fail to clean up after marking the record ended. On a repeated close, retry guest cleanup. Clean up model spend if guest cleanup succeeds. After cleanup succeeds, try to update the comment if the service knew about the preview before the close that ended it. When the service successfully cleans up an enabled counting proxy, it removes the count so a reopened pull request starts from zero.
