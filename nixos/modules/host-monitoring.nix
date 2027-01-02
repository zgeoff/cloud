{
  imports = [
    ./impd-local-health.nix
    ./host-cgroup-cpu.nix
    ./switch-alert.nix
  ];

  # The loopback probe owns the textfile directory that the other timers write to.
  services.impd-local-health.enable = true;
  services.host-cgroup-cpu.enable = true;
  services.switch-alert.enable = true;
}
