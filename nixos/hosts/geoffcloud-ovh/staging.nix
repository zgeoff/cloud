# The staging system: the OVH hardware with no workload, to install the server, prove it and copy
# the live pool to it. It never imports or unlocks tank at boot, so a copied pool starts nothing:
# two hosts with the live identity would share its tunnels, act twice through its services and
# clear each other's backup locks. checks/geoffcloud-ovh-staging-eval.nix holds it to that.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  topology = import ../../topology.nix;
  # the Onidel host, which sends the live pool here over public SSH
  onidelHost = topology.vm.publicIPv4;
  sshSources = [ onidelHost ] ++ config.geoffcloud.ovhStaging.installerSSHSources;
  ipv6Sources = builtins.filter (lib.hasInfix ":") sshSources;
  ipv4Sources = lib.subtractLists ipv6Sources sshSources;
  toAcceptRule =
    family: sources:
    lib.optionalString (
      sources != [ ]
    ) "${family} saddr { ${lib.concatStringsSep ", " sources} } tcp dport 22 accept\n";
in
{
  options.geoffcloud.ovhStaging.installerSSHSources = lib.mkOption {
    type = lib.types.listOf lib.types.str;
    default = [ ];
    description = ''
      Addresses or CIDRs, besides the Onidel host, that reach public port 22 until the server is on
      the tailnet. The installer sets them outside the repo (docs/runbooks/ovh-server.md).
    '';
  };

  config = {
    networking.hostName = "geoffcloud-ovh-staging";
    # not geoffcloud's, which is the live pool's
    networking.hostId = "8e3a1f6c";

    users.users.root.openssh.authorizedKeys.keyFiles = [ ../../keys/zgeoff-agent.pub ];

    networking.firewall = {
      enable = true;
      # Tailscale's direct connections; port 22 is open to the sources below alone
      allowedUDPPorts = [ config.services.tailscale.port ];
      trustedInterfaces = [ "tailscale0" ];
      extraInputRules = toAcceptRule "ip" ipv4Sources + toAcceptRule "ip6" ipv6Sources;
    };

    # The installer reaches this server over SSH without checking its host key, and the remote
    # console is the one way to it that no intermediary on the network can answer. The console's
    # login prompt shows the key's fingerprint, and the installer sends the tailnet auth key only to
    # a server that presents it (docs/runbooks/ovh-server.md).
    systemd.services.ssh-fingerprint-issue = {
      description = "Show the SSH host key's fingerprint at the console's login prompt";
      wantedBy = [ "multi-user.target" ];
      wants = [
        "sshd-keygen.service"
        "getty-pre.target"
      ];
      after = [ "sshd-keygen.service" ];
      before = [ "getty-pre.target" ];
      path = [ config.services.openssh.package ];
      serviceConfig.Type = "oneshot";
      script = ''
        mkdir -p /run/issue.d
        ssh-keygen -l -f /etc/ssh/ssh_host_ed25519_key.pub > /run/issue.d/ssh-fingerprint.issue
      '';
    };

    # what a pool transfer needs
    environment.systemPackages = with pkgs; [
      git
      gptfdisk
      htop
      mbuffer
      pv
      smartmontools
      tmux
    ];
  };
}
