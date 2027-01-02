# tank/ingest: the datasets that hold what other projects send the cluster
# (docs/design/observability-rework/telemetry-ingest.md#constraints). Each child has its own quota
# and its own mountpoint, which one local-path StorageClass each points at, so neither child can
# fill the other's space, and neither can fill the rest of tank.
#
# tank/ingest is unencrypted, with no quota of its own. ingest-datasets creates each missing
# dataset, refusing a new child when tank has less than twice its quota available, and sets each
# child's quota on every start, so a change of quota here reaches the host at the next switch.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.ingest-datasets;
  pool = builtins.head (lib.splitString "/" cfg.parent);

  createChild = name: child: ''
    create_child ${lib.escapeShellArg "${cfg.parent}/${name}"} ${lib.escapeShellArg child.quota}
  '';

  datasetScript = pkgs.writeShellApplication {
    name = "ingest-datasets";
    runtimeInputs = [
      config.boot.zfs.package
      pkgs.coreutils
    ];
    text = ''
      parent=${lib.escapeShellArg cfg.parent}
      if ! zfs list -H -o name "$parent" >/dev/null 2>&1; then
        zfs create -o mountpoint=none -o encryption=off "$parent"
      fi
      [ "$(zfs get -H -o value encryption "$parent")" = off ] \
        || { echo "ingest-datasets: $parent is encrypted" >&2; exit 1; }

      create_child() {
        local dataset=$1 quota=$2
        if ! zfs list -H -o name "$dataset" >/dev/null 2>&1; then
          local available needed
          available=$(zfs get -Hp -o value available "$parent")
          needed=$(( 2 * $(numfmt --from=iec "$quota") ))
          if [ "$available" -lt "$needed" ]; then
            echo "ingest-datasets: $parent has $available bytes available, under twice $dataset's quota of $quota; halve the quota in services.ingest-datasets" >&2
            exit 1
          fi
          zfs create -o mountpoint=legacy -o encryption=off -o quota="$quota" "$dataset"
        fi
        [ "$(zfs get -H -o value mountpoint "$dataset")" = legacy ] \
          || { echo "ingest-datasets: $dataset has no legacy mountpoint" >&2; exit 1; }
        zfs set quota="$quota" "$dataset"
      }

      ${lib.concatStrings (lib.mapAttrsToList createChild cfg.children)}
    '';
  };
in
{
  options.services.ingest-datasets = {
    enable = lib.mkEnableOption "the tank/ingest datasets, each with its quota";

    parent = lib.mkOption {
      type = lib.types.str;
      default = "tank/ingest";
      description = "The parent dataset: unencrypted, mounted nowhere, with no quota.";
    };

    children = lib.mkOption {
      type = lib.types.attrsOf (
        lib.types.submodule {
          options = {
            quota = lib.mkOption {
              type = lib.types.str;
              description = "The child's quota, in zfs's units, such as 8G.";
            };
            mountPoint = lib.mkOption {
              type = lib.types.str;
              description = "Where the child mounts, which its StorageClass's node path names.";
            };
          };
        }
      );
      default = { };
      example = {
        bugsink = {
          quota = "8G";
          mountPoint = "/var/lib/ingest/bugsink";
        };
      };
      description = "The children of the parent, by dataset name.";
    };
  };

  config = lib.mkIf cfg.enable {
    fileSystems = lib.mapAttrs' (
      name: child:
      lib.nameValuePair child.mountPoint {
        device = "${cfg.parent}/${name}";
        fsType = "zfs";
        options = [
          "nofail"
          "x-systemd.requires=ingest-datasets.service"
        ];
      }
    ) cfg.children;

    systemd.services.ingest-datasets = {
      description = "the tank/ingest datasets";
      wantedBy = [ "multi-user.target" ];
      # with no pool the unit stays inactive on a failed dependency, as the other pool units do
      requires = [ "zfs-import-${pool}.service" ];
      wants = [ "zfs-import.target" ];
      after = [
        "zfs-import.target"
        "zfs-import-${pool}.service"
      ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        ExecStart = lib.getExe datasetScript;
      };
    };
  };
}
