# shellcheck shell=bash
# What differs between the two hosts that the switch scripts act on. Each of them sources this file
# first, so an unknown SWITCH_TARGET is a usage error (exit 2) before anything runs. SWITCH_TARGET is
# geoffcloud when unset, or geoffcloud-home, the server at the owner's home, which the switch-home
# job of the Host run sets.
# shellcheck disable=SC2034 # the scripts that source this file read them

switch_target="${SWITCH_TARGET-geoffcloud}"
case "$switch_target" in
  geoffcloud)
    # the node of packages/topology whose tailnet address is the host, and the variable that an
    # operator sets to reach the host under another destination
    switch_node=geoffcloud
    switch_host_override="${GEOFFCLOUD_HOST:-}"
    switch_tag=deployed/host
    switch_inputs=host-inputs.txt
    # a change to one of these holds an unattended switch (check-switch-sources.sh)
    switch_storage=(nixos/hosts/geoffcloud-ovh/disko.nix nixos/modules/tank-cloud.nix nixos/modules/imp-dataset-key.nix)
    switch_nix_store=geoffcloud-nix-store
    # what must be mounted before an activation writes the boot files; empty for no check
    switch_mounts=()
    # the health checks, each a script beside this file that takes the host
    switch_checks=(check-nixie-ready check-impd-artifacts check-hugetlb-pool check-imp-start)
    # what runs between an activation and its checks (wait-for-impd.sh, top-up-hugetlb-pool.sh).
    # An activation that restarts imp-host leaves impd refusing connections for a few seconds after
    # nixie reports ready, and the checks would fail on that alone
    switch_settle=(wait-for-impd)
    # where impd-db-tools finds what it defaults to elsewhere; empty for the defaults
    switch_copy_environment=
    switch_impd_dataset=
    # the unit that alerts from the host when an activation fails
    switch_alert_unit=switch-geoffcloud-alert.service
    switch_runbook=docs/runbooks/host-switches.md
    switch_held_runbook=docs/runbooks/prod-apply.md#read-a-held-failed-or-skipped-switch
    ;;
  geoffcloud-home)
    switch_node=geoffcloudHome
    switch_host_override="${GEOFFCLOUD_HOME_HOST:-}"
    switch_tag=deployed/home
    switch_inputs=home-inputs.txt
    switch_storage=(nixos/hosts/geoffcloud-home/disko.nix nixos/hosts/geoffcloud-home/create-pools.sh)
    switch_nix_store=geoffcloud-home-nix-store
    # both mount with nofail, and an activation writes to the system pool under one that is missing
    switch_mounts=(/boot /boot-fallback)
    # no k3s and no nixie, and an atc daemon of its own
    switch_checks=(check-impd-artifacts check-hugetlb-pool check-imp-start check-atc-daemon-unit)
    switch_settle=(wait-for-impd top-up-hugetlb-pool)
    # /root/imp-db-backups is no mount there, and impd's dataset is on the pool fast
    switch_copy_environment='COPY_IMPD_DB_ALLOW_UNMOUNTED=1 '
    switch_impd_dataset=fast/imp
    # the host has no alert unit, and the job's own alert covers it
    switch_alert_unit=
    switch_runbook=docs/runbooks/home-server.md
    switch_held_runbook=docs/runbooks/home-server.md#read-a-held-or-failed-switch
    ;;
  *)
    echo "switch-target: SWITCH_TARGET must be geoffcloud or geoffcloud-home, not '$switch_target'" >&2
    exit 2
    ;;
esac
