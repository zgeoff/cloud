# Guest memory

Fixed and elastic guests share one RAM budget on geoff.cloud. The host sets aside a pool of 2 MiB pages for fixed guests that can use it. Elastic guests use RAM outside the pool, even when the pool has free pages. The imp daemon keeps capacity for nixie sandboxes and decides whether a guest can boot, wake, or grow.

A fixed guest keeps the memory size it boots with. An elastic guest can add or return memory while it runs, between its boot size and its configured maximum.

## Huge pages

With a measured nonempty pool, the imp daemon subtracts its size from `IMP_RAM_BUDGET_MIB` and floors the ordinary-page budget at zero. Increasing the pool within that budget leaves less room for elastic coding sessions, previews, and image builders. The kernel reserves the pool early in boot. When the owner changes `vm.nr_hugepages` on a running host, fragmented memory can leave the pool short, so the host switch checks the actual count after activation.

With `IMP_HUGE_PAGES` enabled, the daemon selects the pool at cold boot for fixed guests sized in whole 2 MiB pages. A fixed guest with an odd size in MiB boots on ordinary pages. With `IMP_ELASTIC_TRANSPARENT_HUGE_PAGES` on, the daemon can request transparent huge pages from a supporting kernel at elastic cold boot.

## Reserved capacity

The imp daemon keeps the unused share of `IMP_PRIORITY_RAM_MIB` for requests whose name at admission matches `IMP_PRIORITY_IMPS`. On geoff.cloud that keeps room for `nixie-*` in both the whole budget and the pool. The daemon accounts for those shares separately, so a priority guest on ordinary pages can use its share of the whole budget while leaving the pool share intact. Keep `IMP_PRIORITY_ORDINARY_RAM_MIB` at zero while the reserve is for sandboxes on the pool, so elastic guests can use the ordinary-page budget.

For non-priority admissions, the daemon leaves priority guests out of sleep selection. If measured use exceeds the budget, it can put idle priority guests to sleep to bring usage back down.

## Boot, wake, and growth

Before reserving room for launch, the imp daemon checks that the guest's maximum fits the whole budget and any applicable ordinary-page budget. For a cold boot it reserves `IMP_BOOT_RESERVE_PERCENT` of boot memory, rounded up to whole MiB. To admit a snapshot restore, it reserves the larger of the snapshot's recorded RAM and `IMP_WAKE_RESERVE_MIB`. The daemon serializes those decisions and accounts for live reservations when checking measured use.

For a guest on the pool, the daemon checks the full fixed size against free pages after accounting for pending launches and pages running guests can still touch. Non-priority admissions must leave the unused priority share free too. Firecracker maps pool pages without reserving them, and the kernel supplies no pages beyond the pool, so Firecracker can die with `SIGBUS` if the pool runs out. Keep the pool check ahead of attempts to free RAM. The daemon refuses a pool shortfall without sleeping guests.

The daemon chooses wake pages based on the snapshot's recorded page type. Before launching a pool-backed boot or wake, the daemon requires read and write access to `/dev/userfaultfd` for the page handler. With huge pages disabled, the daemon restores a pool-backed snapshot on ordinary pages. It drops the transparent huge-page hint on wake. If the ordinary-page budget refuses initial wake admission for a fixed guest that qualifies for the pool, the daemon tries a cold boot with its own admission. A caller that needs the saved memory must check whether the wake fell back.

For a RAM shortfall, the daemon can reclaim memory from idle elastic guests before sleeping eligible guests, starting with the least recently active. Busy guests and guests with active holds are ineligible for sleep selection. When the ordinary-page budget determines the shortfall, the daemon picks sleep candidates on ordinary pages, because sleeping a pool-backed guest returns its guest memory to the pool. Boot and wake can return `RAM_BUDGET_EXCEEDED` when admission cannot find room. The daemon checks room again for each elastic growth step, so a guest can boot when there is room for its launch reservation and grow later as memory becomes available.
