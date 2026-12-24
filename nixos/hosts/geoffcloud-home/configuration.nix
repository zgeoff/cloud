# The home server: a host for agents' imps, on the owner's home network and the tailnet. It has no
# public route, no cluster and none of geoffcloud's services, and it never holds the only copy of
# anything. Its impd has its own name, so it shares no tailnet node, domain or backup repository with
# geoffcloud's.
{ pkgs, ... }:
let
  # the private ranges a home network can use
  privateRanges = [
    "10.0.0.0/8"
    "172.16.0.0/12"
    "192.168.0.0/16"
  ];
  topology = import ../../topology.nix;
  tailscaleDirectPort = topology.tailnet.directPort;
in
{
  imports = [
    ../geoffcloud/base.nix
    ../../modules/agent-image-build.nix
  ];

  networking.hostName = "geoffcloud-home";
  networking.hostId = "c7d4190e";

  users.users.root.openssh.authorizedKeys.keyFiles = [ ../../keys/zgeoff-agent.pub ];

  networking.firewall = {
    enable = true;
    trustedInterfaces = [ "tailscale0" ];
    # OpenSSH answers on the home network too, by key only, so the server can be reached when the
    # tailnet can't
    interfaces.lan0 = {
      allowedTCPPorts = [ 22 ];
      allowedUDPPorts = [ tailscaleDirectPort ];
    };
  };

  # imp-host's container inherits these resolvers. A public one keeps its lookups off the home
  # router, which the rules below close to it.
  networking.nameservers = [
    "1.1.1.1"
    "9.9.9.9"
  ];
  networking.dhcpcd.extraConfig = "nohook resolv.conf";

  # Imps never reach the home network: impd's open egress mode allows private addresses, and the
  # router, the PC and everything else at home are on them. The exception is imp-host's own
  # tailscaled, which connects straight to tailnet devices at home from this one port.
  networking.nftables.tables.home-network = {
    family = "inet";
    content = ''
      chain forward {
        type filter hook forward priority filter - 10; policy accept;
        iifname "podman*" udp sport ${toString tailscaleDirectPort} ip daddr { ${builtins.concatStringsSep ", " privateRanges} } accept
        iifname "podman*" oifname "lan0" ip daddr { ${builtins.concatStringsSep ", " privateRanges} } drop
      }
    '';
  };

  boot.zfs.extraPools = [ "bulk" ];

  services.imp = {
    enable = true;
    zfs = {
      pool = "fast";
      arcMaxMiB = 8192;
    };
    # the pool of huge pages below, plus 4096 MiB on ordinary pages for an elastic imp that finds the
    # pool full
    ramBudgetMiB = 28672;
    hostFirewall = "none";
    tailscaleAuthKeyFile = "/var/lib/imp-host/secrets/tailscale-authkey";
    settings = {
      IMP_TAILSCALE_HOSTNAME = "imp-geoffcloud-home";
      # the name of this impd in each identity token that its broker signs; no other impd may use it
      IMP_IDENTITY_ISSUER = "geoffcloud-home";
      # guest pages as on geoffcloud (docs/architecture/compute/guest-memory.md#huge-pages)
      IMP_HUGE_PAGES = "2M";
      IMP_ELASTIC_POOL_PAGES = "on";
      IMP_ELASTIC_TRANSPARENT_HUGE_PAGES = "off";
      IMP_BUILD_MEMORY_MIB = 1024;
      IMP_BUILD_MAX_MEMORY_MIB = 4096;
    };
  };

  # builds the `agent` image that coding sessions boot, from this repository's main, as geoffcloud
  # does (docs/runbooks/agent-image.md). The token is staged by hand.
  services.agent-image-build = {
    enable = true;
    impdURL = "http://127.0.0.1:${toString topology.imp.apiPort}";
    impTokenFile = "/var/lib/agent-image-build-secrets/imp-token";
    # no collector runs here, so the outcome stays beside the build's own state
    textfileDir = "/var/lib/agent-image-build";
  };

  # 24 GiB of 2 MiB pages for imps: 12 imps of 2 GiB
  boot.kernel.sysctl."vm.nr_hugepages" = 12288;

  # The ZFS cache limit on the kernel command line. imp's module sets it in modprobe.d, which the
  # initrd does not read, and the initrd loads zfs for rpool.
  boot.kernelParams = [ "zfs.zfs_arc_max=${toString (8192 * 1024 * 1024)}" ];

  environment.systemPackages = with pkgs; [
    efibootmgr
    git
    gptfdisk
    htop
    nvme-cli
    smartmontools
    tmux
  ];
}
