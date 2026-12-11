# Git clone sources

A coding session can clone a public GitHub repository from a mirror on the cloud host. The host's atc daemon asks for a clone source, and the imp reads Git objects from it. The mirror is optional, so atc can use the original repository when the mirror is unavailable. Once atc accepts a commit from the mirror, changing where it clones from leaves that commit fixed.

```mermaid
flowchart LR
    Atc["atc daemon"] -->|Repository, ref, optional pin| Mirror["Mirror service"]
    Mirror -->|Clone URL and checkout commit| Atc
    Atc -->|Clone and check out| Imp["imp"]
    Imp -->|Read Git objects| Git["Git daemon"]
    Imp -->|Clone or retry from upstream| Origin["Original repository"]
```

A mirror is a bare Git repository, which holds objects and refs without a working tree. A pin fixes a named ref's checkout to a full commit ID. [Coding sessions](coding-sessions.md) covers workspace preparation.

## Mirror admission

Atc asks through the configured `cloneMirror.socket` when the target clones inside the imp and the session starts from a Git URL without a workspace credential. For a credentialed source, atc clones on the host and uploads the workspace, so the credential stays with the atc daemon. The mirror service accepts plain GitHub HTTPS repository URLs and uses anonymous Git access without following redirects. It folds case and an optional lowercase `.git` suffix into one mirror name. Keep rejecting repository names that still end in `.git` after normalization, because the Git daemon can append that suffix when it looks for a mirror.

On a miss, atc uses the original repository while the service can start a background clone. The single clone slot, size cooldown and total size limit gate background clone starts. Existing mirrors can still grow on fetch. Publish a mirror with a rename after the anonymous fetch succeeds, the clone fits its size limit, and the service records the GitHub repository ID and the passing public check. This keeps partial clones out of the Git daemon's view.

## Checkout commit

Overlapping lookups for the same mirror share a fetch result and resolve their own refs against the refreshed branches and tags after a successful fetch. The service refreshes and prunes existing mirrors' refs atomically under the same per-mirror lock that upkeep uses. Atc can fall back if the answer takes too long while the fetch runs on under its own deadline.

A full lowercase ID in the ref takes precedence over a pin. Otherwise a pin fixes the commit and a branch match supplies the local branch name. For an unpinned name, a matching refreshed ref supplies the commit, with a branch winning over a tag for an unqualified name. The service resolves the chosen object to a commit before returning it, so a missing object or a tag pointing to a tree cannot stand in for a checkout.

Atc validates the returned URL and branch and requires an exact match when the request fixes a commit. The imp verifies the checkout against the accepted commit and sets `origin` to the original repository. If the lookup fails, atc resolves named refs against the original repository. If a mirror clone fails, atc can retry in the imp or upload a host clone at the accepted commit and branch without resolving the ref again. Submodules and Git LFS fail the checkout because the same commit has them at either source.

## Serving and retention

The Git daemon serves an exported mirror read-only and refuses a clone if the public-check timestamp is missing, has nondigits or is older than `maxCheckAgeSeconds`. The mirror service can renew that check after successful anonymous Git access while the daily GitHub repository ID check is current. At the daily check, compare the ID with the one recorded at publication so a changed ID blocks renewal. A transient upstream failure alone leaves the last passing check in place to age out. A failed fetch yields no clone source, but a successful fetch can still yield one when the ID check is overdue. Keep the freshness check at the Git daemon so it applies even after the lookup succeeds.

The service removes a mirror when Git fails before timeout with a missing-repository, authentication or redirect error, or when the GitHub API check finds no public repository or a changed ID. Upkeep evicts idle mirrors based on lookups that find them, so a request can keep a mirror active even if the clone fails. The service checks an existing mirror's size even after a failed fetch, because Git can write objects before failing. If a fetch finds an oversized mirror, the service removes it and puts the repository on cooldown.

When refreshing a mirror, the service compares branch and tag tips before and after the fetch even when Git reports failure, so it can retain tips the fetch left unreachable. Upkeep expires hidden refs holding those tips and collects unreachable objects. Upkeep leaves failed collection pending for a later pass. Treat these holds as local retention. The separate clone can still fail to obtain the commit.
