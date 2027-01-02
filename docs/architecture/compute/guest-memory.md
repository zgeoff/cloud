# Guest memory

Fixed and elastic guests share one RAM budget on geoff.cloud. The host reserves a pool of huge pages
that both kinds run on. An elastic guest that finds the pool full at a cold boot uses RAM outside
it. The imp daemon keeps capacity for nixie sandboxes and decides whether a guest can boot, wake, or
grow.

A fixed guest keeps the memory size it boots with. An elastic guest can add or return memory while
it runs, between its boot size and its configured maximum.

For pool changes and recovery, follow the
[host switch procedure](../../runbooks/host-switches.md#prepare-and-switch).

## Huge pages

If the measured pool contains pages, the imp daemon subtracts its size from `IMP_RAM_BUDGET_MIB`.
The ordinary-page budget cannot fall below zero. The ordinary-page budget must hold the largest
maximum of any elastic guest. The daemon refuses a guest off the pool when its maximum is larger
than this budget, so that guest can't boot while the pool is full. The kernel reserves the pool
early in boot. The host switch checks the page count after activation because a running host with
fragmented memory can reserve fewer pages than you set in `vm.nr_hugepages`.

With `IMP_HUGE_PAGES` enabled, the daemon uses the pool at cold boot for fixed guests whose memory
size is a whole number of huge pages. A fixed guest of any other size boots on ordinary pages. With
`IMP_ELASTIC_POOL_PAGES` enabled too, an elastic guest boots and grows on the pool. When the pool
lacks room for its boot memory, a cold boot falls back to ordinary pages. geoff.cloud turns
`IMP_ELASTIC_TRANSPARENT_HUGE_PAGES` off, because several active guests on transparent huge pages
slow down many times over on a host that is itself a virtual machine.

## Reserved capacity

At admission, the imp daemon saves the unused share of `IMP_PRIORITY_RAM_MIB` for requests with a
name that matches `IMP_PRIORITY_IMPS`. On geoff.cloud, the daemon reserves room for `nixie-*` in
both the whole budget and the pool. The host switch's check imp, `switch-check-*`, shares that room,
so a host full of awake imps doesn't hold the switch. The daemon accounts for those shares
separately, so a priority guest on ordinary pages can use its share of the whole budget while
leaving the pool share intact. When you reserve memory for sandboxes that use the pool, keep
`IMP_PRIORITY_ORDINARY_RAM_MIB` at zero so an elastic guest that finds the pool full can use the
ordinary-page budget.

The build of a boot template counts as a non-priority guest of the same size, so it can't take the
priority share. If the build doesn't fit, the daemon skips it and boots the guest without a
template.

When admitting a non-priority guest, the daemon never puts priority guests to sleep to make room. If
measured use exceeds the budget, it can put idle priority guests to sleep to bring usage back down.

## Boot, wake, and growth

Before reserving room for launch, the imp daemon checks that the guest's maximum fits the whole
budget and any applicable ordinary-page budget. For a cold boot it reserves
`IMP_BOOT_RESERVE_PERCENT` of boot memory, rounded up to whole MiB. To admit a snapshot restore, it
reserves the larger of the snapshot's recorded RAM and `IMP_WAKE_RESERVE_MIB`. The daemon serializes
those decisions and accounts for live reservations when checking measured use.

For a guest that uses the pool, the daemon checks whether enough pages remain after accounting for
pending launches and pages that running guests can still access. A fixed guest counts its full size,
and an elastic guest counts its boot memory plus what it has added or been promised. To admit a
non-priority guest or let one grow, the daemon must leave the unused priority share free.
Firecracker maps pool pages without reserving them, and the kernel supplies pages only from the
pool, so Firecracker can exit with `SIGBUS` if the pool runs out. Keep the pool check ahead of
attempts to free RAM. If the pool is short, the daemon refuses a wake or a growth step without
putting guests to sleep, and the guest that asked keeps its memory. Before it refuses growth, it
takes spare pool memory back from idle elastic guests.

When the daemon wakes a guest, it chooses the page type from the snapshot. Before launching a
pool-backed boot or wake, the daemon requires read and write access to `/dev/userfaultfd` for the
page handler. With huge pages disabled, the daemon restores a pool-backed snapshot on ordinary
pages. It drops the transparent huge-page hint on wake. If the daemon cannot admit a wake request
within the ordinary-page budget and the fixed guest qualifies for the pool, the daemon tries a cold
boot with a separate admission check. If you need the saved memory, check whether the daemon fell
back to a cold boot.

For a RAM shortfall, the daemon can reclaim memory from idle elastic guests before sleeping eligible
guests, starting with the least recently active. The daemon excludes busy guests and guests with
active holds when it picks guests to put to sleep. If the shortfall is in the ordinary-page budget,
the daemon picks guests on ordinary pages because putting a pool-backed guest to sleep returns its
memory to the pool. Boot and wake can return `RAM_BUDGET_EXCEEDED` when admission cannot find room.
The daemon checks room again for each elastic growth step, so a guest can boot when there is room
for its launch reservation and grow later as memory becomes available.
