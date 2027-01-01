# The home server: a host for agents' imps, on the owner's home network and the tailnet. It has no
# public route, no cluster and none of geoffcloud's services, and it never holds the only copy of
# anything but the last mirror of a repo that is gone from GitHub and the older versions in the PC's
# backups. Its impd has its own name, so it shares no tailnet node, domain or backup repository with
# geoffcloud's.
{ lib, pkgs, ... }:
let
  topology = import ../../topology.nix;
  atcAgents = import ../../atc-agents.nix;
  getHostPort =
    name: lib.findFirst (entry: entry.name == name) null (import ../../exposure.nix).entries;
  impdPort = toString topology.imp.apiPort;
  # impd's API through the host's own tailnet address
  impdTailnetPort = topology.tailnet.nodes.geoffcloudHome.impdPort;
  inherit (topology.tailnet.nodes.geoffcloudHome) sshPort;
  clearBandwidthLimits = ''
    tc qdisc del dev lan0 ingress 2>/dev/null || true
    tc qdisc del dev lan0 root 2>/dev/null || true
    ip link del wan-in 2>/dev/null || true
  '';
in
{
  imports = [
    ../geoffcloud/base.nix
    ../../modules/agent-image-build.nix
    ../../modules/atc-daemon.nix
    ../../modules/boxxy-skills.nix
    ../../modules/bridge-relays.nix
    ../../modules/github-mirror.nix
    ../../modules/home-copy-receiver.nix
    ../../modules/pc-backup.nix
  ];

  networking.hostName = "geoffcloud-home";
  networking.hostId = "c7d4190e";

  systemd.services.home-bandwidth = {
    description = "Limit internet traffic on the home server";
    wantedBy = [
      "multi-user.target"
      "sys-subsystem-net-devices-lan0.device"
    ];
    bindsTo = [ "sys-subsystem-net-devices-lan0.device" ];
    after = [ "sys-subsystem-net-devices-lan0.device" ];
    path = [ pkgs.iproute2 ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
    };

    preStart = clearBandwidthLimits;
    script = ''
      ip link add wan-in type ifb
      ip link set wan-in up
      tc qdisc add dev wan-in root cake bandwidth 60mbit ingress
      tc qdisc add dev lan0 root handle 1: prio bands 2 priomap 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
      tc qdisc add dev lan0 parent 1:2 cake bandwidth 5mbit
      tc qdisc add dev lan0 ingress

      # Keep local transfers in the first band and redirect only internet downloads.
      shape() {
        local protocol=$1 pref=$2 network
        shift 2
        for network in "$@"; do
          tc filter add dev lan0 parent 1: protocol "$protocol" pref "$pref" flower dst_ip "$network" classid 1:1
          tc filter add dev lan0 ingress protocol "$protocol" pref "$pref" flower src_ip "$network" action pass
        done
        tc filter add dev lan0 parent 1: protocol "$protocol" pref "$((pref + 1))" matchall classid 1:2
        tc filter add dev lan0 ingress protocol "$protocol" pref "$((pref + 1))" matchall action mirred egress redirect dev wan-in
      }
      shape ip 10 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 224.0.0.0/4 255.255.255.255/32
      shape ipv6 12 fe80::/10 fc00::/7 ff00::/8
    '';

    postStop = clearBandwidthLimits;
  };

  # A tag of its own, since imps' impd nodes carry tag:imp and none of those may get an SSH rule.
  # Tailscale SSH answers on the tailnet, where the policy lets admins in, and the job of the Main
  # run that switches this server, as root. OpenSSH answers on the home network, by key only, the
  # way in when the tailnet is down. --ssh is a set flag, because up flags apply only at a login, and
  # a node already in the tailnet keeps its tag until it is changed in the admin console
  # (docs/runbooks/home-server.md).
  services.tailscale.extraUpFlags = lib.mkForce [
    "--advertise-tags=${topology.tailnet.tags.cloudHome}"
  ];
  services.tailscale.extraSetFlags = [ "--ssh" ];

  # Tailscale SSH takes port 22 of the tailnet address and ignores keys, so the nightly copy and the
  # PC's backups, whose keys each run one command, reach OpenSSH on a second port
  # (docs/runbooks/home-copy.md, docs/runbooks/pc-backup.md)
  services.openssh.ports = [
    22
    sshPort
  ];
  users.users.root.openssh.authorizedKeys.keyFiles = [ ../../keys/zgeoff-agent.pub ];

  networking.firewall = {
    enable = true;
    trustedInterfaces = [ "tailscale0" ];
    # OpenSSH answers on the home network too, by key only, so the server can be reached when the
    # tailnet can't
    interfaces.lan0 = {
      allowedTCPPorts = [ 22 ];
      allowedUDPPorts = [ topology.tailnet.directPort ];
    };
  };

  # A tap on the case's power button does nothing, because a cat can reach it. Holding the button
  # still cuts the power, which the motherboard does by itself.
  services.logind.settings.Login.HandlePowerKey = "ignore";

  # imp-host's container inherits these resolvers. A public one keeps its lookups off the home
  # router, which the rules below close to it.
  networking.nameservers = [
    "1.1.1.1"
    "9.9.9.9"
  ];
  networking.dhcpcd.extraConfig = "nohook resolv.conf";

  # Imps never reach the home network: impd's open egress mode allows private addresses, and the
  # router, the PC and everything else at home are on them. The rule covers imp-host's own tailscaled
  # too, because an imp's traffic leaves the container from the same address as the daemon's.
  networking.nftables.tables.home-network = {
    family = "inet";
    content = ''
      chain forward {
        type filter hook forward priority filter - 10; policy accept;
        iifname "podman*" oifname "lan0" ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 } drop
      }
    '';
  };

  # impd's API on the host's tailnet address. imp-host's tailscaled sits behind the container's NAT,
  # so a machine at home reaches it only through a distant Tailscale relay, while the host's own
  # tailscaled connects straight over the home network. The firewall opens the port to the tailnet
  # alone.
  systemd.sockets.impd-tailnet = {
    description = "impd's API for the tailnet";
    wantedBy = [ "sockets.target" ];
    listenStreams = [ "0.0.0.0:${toString impdTailnetPort}" ];
  };
  systemd.services.impd-tailnet = {
    description = "impd's API for the tailnet";
    serviceConfig = {
      ExecStart = "${pkgs.systemd}/lib/systemd/systemd-socket-proxyd 127.0.0.1:${impdPort}";
      DynamicUser = true;
      ProtectSystem = "strict";
      ProtectHome = true;
      PrivateDevices = true;
      NoNewPrivileges = true;
      CapabilityBoundingSet = "";
    };
  };

  # The sessions' reads from 1Password Connect, their telemetry to pepys ingest, their calls to the
  # stickybeak API and the bug builds' reads of Grafana, all on geoffcloud. The broker inside imp-host
  # can't use the host's tailnet address, so it dials these relays on Podman's bridge, and each one
  # dials geoffcloud's relay for this server. The first three have the ports of geoffcloud's own.
  services.bridge-relays =
    let
      relay = name: remoteName: relayOnPort (getHostPort name).port remoteName;
      relayOnPort = port: remoteName: {
        inherit port;
        interface = topology.podman.bridge;
        address = topology.podman.bridgeAddress;
        allowedSubnet = topology.podman.subnet;
        target = "${topology.tailnet.nodes.geoffcloud.address}:${toString (getHostPort remoteName).port}";
      };
    in
    {
      onepassword-connect-relay = relay "onepassword-connect-relay" "onepassword-connect-home-relay";
      pepys-ingest-relay = relay "pepys-ingest-relay" "pepys-ingest-home-relay";
      stickybeak-relay = relay "stickybeak-relay" "stickybeak-home-relay";
      grafana-mcp-agents-relay = relayOnPort topology.grafanaMCPAgents.homeServerRelayPort "grafana-mcp-agents-home-relay";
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
    ramBudgetMiB = 40960;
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
      # no SSH gateway: nothing signs in to an imp over SSH
      IMP_SSH_PORT = 0;
    };
  };

  # builds the `agent` image that coding sessions boot, from this repository's main, as geoffcloud
  # does (docs/runbooks/agent-image.md). The token is staged by hand.
  services.agent-image-build = {
    enable = true;
    impdURL = "http://127.0.0.1:${impdPort}";
    impTokenFile = "/var/lib/agent-image-build-secrets/imp-token";
    # no collector runs here, so the outcome stays beside the build's own state
    textfileDir = "/var/lib/agent-image-build";
  };

  # An atc daemon of this server's own, so its sessions run with every other machine off. It listens on
  # the tailnet alone, and a client needs its bearer token. The three files in
  # /var/lib/atc-daemon-secrets are staged by hand (docs/runbooks/home-server.md).
  services.atc-daemon = {
    enable = true;
    package = pkgs.callPackage ../../packages/atc.nix { };
    listen = "${topology.tailnet.nodes.geoffcloudHome.address}:${toString topology.atc.daemonPort}";
    tokenFile = "/var/lib/atc-daemon-secrets/gateway-token";
    impTokenFile = "/var/lib/atc-daemon-secrets/imp-token";
    # reads the private repos that a session is started on, with a read-only App of this server's own
    githubAppToken = {
      enable = true;
      appFile = "/var/lib/atc-daemon-secrets/github-app.json";
    };
    targets.geoffcloud-home = {
      provider = "imp";
      url = "http://127.0.0.1:${impdPort}";
      tokenFile = "/run/credentials/atc-daemon.service/imp-token";
      impPrefix = "harness-";
      image = "agent";
      guestATC = "/usr/local/bin/atc";
      memoryMib = 1024;
      maxMemoryMib = 3072;
      rebindChangedAuth = true;
    };
    defaultTarget = "geoffcloud-home";
    inherit (atcAgents) authProfiles;
    agents =
      let
        claudeProfiles = [
          "claude"
          "github"
          "linear"
          "op-connect"
          "pepys-telemetry"
          "stickybeak"
          "codex"
          "files-upload"
        ];
        claudeEnv = atcAgents.noArtifactEnv // atcAgents.uploadEnv;
        everySkill = [ "${topology.boxxy.skillsRoot}/current/skills/*" ];
        boxxyAgents = atcAgents.buildBoxxyAgents {
          inherit (atcAgents) claudeAuth claudeSettings;
          inherit claudeProfiles claudeEnv;
        };
      in
      boxxyAgents
      // {
        boxxy-build-bug = atcAgents.buildBoxxyBugAgent boxxyAgents.boxxy-build;
        claude = {
          auth = atcAgents.claudeAuth // {
            profiles = claudeProfiles;
          };
          settings = atcAgents.claudeSettings;
          env = claudeEnv;
          skills = everySkill;
        };
        codex = {
          auth.profiles = [
            "codex"
            "github"
            "pepys-telemetry"
            "stickybeak"
          ];
          skills = everySkill;
        };
      };
    # the clients that geoffcloud's daemon lets in, through the atc gateway or straight from the
    # owner's machines
    principals = {
      "0hpE6styFKfCcbWrvigzCp9HbZU5nVgY".targets = [ "geoffcloud-home" ];
      "service:boxxy".targets = [ "geoffcloud-home" ];
      "service:nixie".targets = [ "geoffcloud-home" ];
      "service:wringer-ro".targets = [ "geoffcloud-home" ];
    };
  };

  # the shared skills that each session above loads
  services.boxxy-skills = {
    enable = true;
    # no collector runs here, so nothing reads the time of the last update
    textfileDir = "/run";
  };

  # a copy of the owner's GitHub repos on the hard drive (docs/runbooks/github-mirror.md). The App's
  # key is staged by hand.
  services.github-mirror = {
    enable = true;
    owner = "zgeoff";
  };

  # the restic repository that the PC backs up to, on the hard drive (docs/runbooks/pc-backup.md)
  services.pc-backup = {
    enable = true;
    clientPublicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHBa/wayQ2m7Z2T2XbLOjs1mB+LCvoSvqx4KlSmXJIfD pc-backup";
  };

  # keeps geoffcloud-ovh's nightly copy, still encrypted, on bulk (docs/runbooks/home-copy.md)
  services.home-copy-receiver = {
    enable = true;
    senderPublicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDbt+Rvlm04XcwDY4APCxb2XiKU7hjJK+vb7K9cVh+kY home-copy";
  };

  # 36 GiB of 2 MiB pages for imps: 12 agent imps at their 3 GiB maximum
  boot.kernel.sysctl."vm.nr_hugepages" = 18432;

  # The ZFS cache limit on the kernel command line. imp's module sets it in modprobe.d, which the
  # initrd does not read, and the initrd loads zfs for rpool.
  boot.kernelParams = [ "zfs.zfs_arc_max=${toString (8192 * 1024 * 1024)}" ];

  environment.systemPackages = with pkgs; [
    # a patched copy for `atc daemon id`; the service runs the unpatched release
    (callPackage ../../packages/atc-interactive.nix {
      atc = callPackage ../../packages/atc.nix { };
    })
    # copy-impd-db-host and restore-impd-db, which a switch that moves imp runs
    # (scripts/switch-geoffcloud.sh)
    (callPackage ../../packages/impd-db-tools { })
    efibootmgr
    git
    gptfdisk
    htop
    nvme-cli
    smartmontools
    tmux
  ];
}
