{
  config,
  lib,
  pkgs,
  ...
}:
let
  topology = import ../topology.nix;
  inherit (topology.tailnet.nodes) geoffcloud geoffcloudHome;
  journalRelay = lib.findFirst (
    entry: entry.name == "home-journal-relay"
  ) null (import ../exposure.nix).entries;
  inherit (topology.nodeExporter) textfileDir;
in
{
  services.nvme-health = {
    enable = true;
    driveCount = 2;
  };

  services.prometheus.exporters.node = {
    enable = true;
    listenAddress = geoffcloudHome.address;
    port = topology.nodeExporter.homePort;
    enabledCollectors = [
      "systemd"
      "textfile"
    ];
    extraFlags = [
      "--collector.textfile.directory=${textfileDir}"
      "--collector.systemd.unit-include=.+[.]service"
    ];
  };

  # The tailnet address can appear after the exporter starts at boot.
  systemd.services.prometheus-node-exporter.serviceConfig = {
    Restart = lib.mkForce "always";
    RestartSec = "15s";
    IPAddressDeny = "any";
    IPAddressAllow = geoffcloud.address;
  };

  services.alloy.enable = true;
  environment.etc."alloy/config.alloy".text = ''
    loki.source.journal "host" {
      max_age       = "1h"
      labels        = { job = "journal", host = "${config.networking.hostName}" }
      relabel_rules = loki.relabel.journal.rules
      forward_to    = [loki.write.ovh.receiver]
    }

    loki.relabel "journal" {
      forward_to = []
      rule {
        source_labels = ["__journal__systemd_unit"]
        target_label  = "unit"
      }
    }

    loki.write "ovh" {
      endpoint {
        url = "http://${geoffcloud.address}:${toString journalRelay.port}/loki/api/v1/push"
      }
    }
  '';

  # ZFS datasets share pool space. Measure each pool once, including unmounted roots.
  systemd.services.home-pool-space = {
    description = "Report free space in the home server's ZFS pools";
    path = [
      config.boot.zfs.package
      pkgs.coreutils
    ];
    serviceConfig.Type = "oneshot";
    script = ''
      set -euo pipefail
      tmp=$(mktemp -p ${textfileDir} .pools.XXXXXX)
      trap 'rm -f "$tmp"' EXIT
      zfs list -Hp -o name,used,avail ${lib.escapeShellArgs topology.homeCopy.pools} |
        while read -r pool used free; do
          echo "home_pool_avail_bytes{volume=\"ZFS pool $pool\"} $free"
          echo "home_pool_size_bytes{volume=\"ZFS pool $pool\"} $((used + free))"
        done > "$tmp"
      chmod 0644 "$tmp"
      mv "$tmp" ${textfileDir}/pools.prom
    '';
  };
  systemd.timers.home-pool-space = {
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnBootSec = "1min";
      OnUnitActiveSec = "5min";
    };
  };
}
