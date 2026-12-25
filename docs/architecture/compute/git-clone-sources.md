# Git clone sources

A coding session can clone a public GitHub repository from a mirror on the cloud host. The host's
atc daemon asks for a clone source, and the imp reads Git objects from that source. Atc can use the
original repository when the mirror is unavailable. Once atc accepts a commit from the mirror, it
keeps that commit even if it switches sources.

```mermaid
flowchart LR
    Atc["atc daemon"] -->|Repository, ref, optional pin| Mirror["Mirror service"]
    Mirror -->|Clone URL and checkout commit| Atc
    Atc -->|Clone and check out| Imp["imp"]
    Imp -->|Read Git objects| Git["Git daemon"]
    Imp -->|Clone or retry from upstream| Origin["Original repository"]
```

A mirror is a bare Git repository, which holds objects and refs without a working tree. A pin fixes
a named ref's checkout to a full commit ID. For workspace preparation, see
[Coding sessions](coding-sessions.md).

## Mirror admission

Atc asks for a clone source through the configured `cloneMirror.socket` when the target clones
inside the imp and the session starts from a Git URL without a workspace credential. When a
workspace credential is supplied for the source, atc clones on the host and uploads the workspace,
so the credential stays with the atc daemon. The mirror service accepts plain GitHub HTTPS
repository URLs and uses anonymous Git access without following redirects. The service ignores case
and strips an optional lowercase `.git` suffix when it names the mirror. Keep rejecting repository
names that still end in `.git` after normalization, because the Git daemon can append that suffix
when it looks for a mirror.

When the service has no mirror for a repository, atc uses the original repository and the service
can start a background clone. The service starts a background clone only when its single clone slot
is free, the repository is off cooldown for size, and the service has room under the total size
limit. Existing mirrors can still grow on fetch. Keep partial clones out of the Git daemon's view.
Rename a clone to publish it only after the anonymous fetch succeeds, the clone fits its size limit,
and the service has recorded the GitHub repository ID and the passing public check.

## Checkout commit

The service shares one fetch result across overlapping lookups for the same mirror. If the fetch
succeeds, the service resolves each lookup's ref against the refreshed branches and tags. The
service refreshes and prunes existing mirrors' refs atomically under the same per-mirror lock that
upkeep uses. If the lookup takes too long, atc can fall back while the fetch continues under its own
deadline.

If the ref is a full lowercase ID, the service uses that ID even if the request includes a pin.
Otherwise, the service uses the pin for the commit and takes the local branch name from a matching
branch. For a name without a pin, the service takes the commit from a matching refreshed ref. If an
unqualified name matches both a branch and a tag, the service uses the branch. The service resolves
the chosen object to a commit before returning a clone source, so the service rejects a missing
object or a tag pointing to a tree.

Atc validates the returned URL and branch. When the request fixes a commit, atc requires the
returned commit to match exactly. The imp verifies the checkout against the accepted commit and sets
`origin` to the original repository. If the lookup fails, atc resolves named refs against the
original repository with the host's git. On geoffcloud-ovh, that git reads the daemon's read-only
GitHub token, so a private repo resolves there. If a mirror clone fails, atc can retry in the imp or
upload a host clone at the accepted commit and branch without resolving the ref again. The checkout
fails for a commit with submodules or Git LFS, because the same commit has them at either source.

## Serving and retention

The Git daemon serves an exported mirror read-only. It refuses a clone if the public-check timestamp
is missing, contains anything other than digits or is older than `maxCheckAgeSeconds`. The mirror
service can renew that check after successful anonymous Git access while the daily GitHub repository
ID check is current. At the daily check, compare the ID with the one recorded at publication so a
changed ID blocks renewal. If the only problem is a transient upstream failure, the service leaves
the last passing check in place to age out. The service returns no clone source after a failed
fetch. After a successful fetch, the service can return a clone source even when the ID check is
overdue. Keep the freshness check at the Git daemon so it applies even after the lookup succeeds.

The service removes a mirror when Git fails before timeout with a missing-repository, authentication
or redirect error, or when the GitHub API check finds no public repository or a changed ID. When
upkeep checks whether a mirror is idle, it counts lookups that find the mirror even if the clone
fails. The service checks an existing mirror's size even after a failed fetch, because Git can write
objects before failing. If the service finds the mirror oversized after a fetch, it removes the
mirror and puts the repository on cooldown.

When refreshing a mirror, the service compares branch and tag tips before and after the fetch even
when Git reports failure, so it can retain tips the fetch left unreachable. Upkeep expires hidden
refs holding those tips and collects unreachable objects. Upkeep leaves failed collection pending
for a later pass. The service retains those tips in the mirror. A separate clone can still fail to
obtain the commit.
