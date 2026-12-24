# What every system of geoff.cloud has, with or without workloads: the access path and Nix.
# configuration.nix imports it, and so does the OVH server's staging system.
let
  topology = import ../../topology.nix;
in
{
  system.stateVersion = "26.05";
  time.timeZone = "Australia/Melbourne";

  # NixOS's firewall in nftables. flushRuleset must stay off: a flush drops the tables that imp,
  # k3s and netavark, Podman's network backend, add.
  networking.nftables = {
    enable = true;
    flushRuleset = false;
  };

  services.openssh = {
    enable = true;
    # tailnet only (the registry's ssh entry): the module's default opens 22 on every interface,
    # the public one included. tailscale0 is trusted, so OpenSSH still answers on the tailnet, and
    # Tailscale SSH stays the access path.
    openFirewall = false;
    settings = {
      PasswordAuthentication = false;
      KbdInteractiveAuthentication = false;
      PermitRootLogin = "prohibit-password";
    };
  };
  users.users.root.openssh.authorizedKeys.keyFiles = [ ../../keys/owner.pub ];

  # Host's own tailnet node: tag:cloud. The auth key is placed at install time
  # by nixos-anywhere --extra-files, minted by Pulumi as a TailnetKey (#5).
  services.tailscale = {
    enable = true;
    authKeyFile = "/var/lib/tailscale/authkey";
    extraUpFlags = [
      "--advertise-tags=${topology.tailnet.tags.cloud}"
      "--ssh"
    ];
    useRoutingFeatures = "client";
  };

  nix.settings = {
    experimental-features = [
      "nix-command"
      "flakes"
    ];
    trusted-users = [ "root" ];
  };
  nix.gc = {
    automatic = true;
    dates = "weekly";
    options = "--delete-older-than 14d";
  };
}
