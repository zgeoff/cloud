{
  description = "NixOS hosts for geoff.cloud";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";
    disko = {
      url = "github:nix-community/disko";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    # imp's host module (zgeoff/impz docs/guides/nixos.md); pinned by flake.lock
    imp = {
      url = "github:zgeoff/impz/4c983e3f";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      disko,
      imp,
      ...
    }:
    let
      # the workloads, on whatever hardware runs them
      workloadModules = [
        disko.nixosModules.disko
        imp.nixosModules.imp
        ./modules/impd-local-health.nix
        ./modules/impd-service-clients.nix
        ./modules/host-build-lag.nix
        ./modules/switch-alert.nix
        ./modules/boxxy-skills.nix
        ./modules/agent-image-build.nix
        ./modules/host-cgroup-cpu.nix
        ./modules/disk-read-ahead.nix
        ./modules/drift-check.nix
        ./modules/atc-daemon.nix
        ./modules/cloud-host-firewall.nix
        ./modules/bridge-relays.nix
        ./modules/preview.nix
        ./modules/git-mirror.nix
        ./modules/model-gateway.nix
        ./modules/host-state-backup.nix
        ./modules/public-front.nix
        ./modules/tank-cloud.nix
        ./modules/imp-dataset-key.nix
        ./hosts/geoffcloud/configuration.nix
      ];
      ovhHardwareModules = [
        ./hosts/geoffcloud-ovh/hardware.nix
        ./hosts/geoffcloud-ovh/disko.nix
      ];
      # geoffcloud's modules, the OVH server's hardware among them, which geoffcloud-no-pool boots in
      # a VM as they are
      geoffcloudModules =
        workloadModules
        ++ ovhHardwareModules
        ++ [
          ./hosts/geoffcloud-ovh/arc-limit.nix
          ./hosts/geoffcloud-ovh/home-copy.nix
          ./modules/nvme-health.nix
          {
            services.nvme-health = {
              enable = true;
              driveCount = 2;
            };
          }
        ];
    in
    {
      nixosConfigurations.geoffcloud = nixpkgs.lib.nixosSystem {
        system = "x86_64-linux";
        modules = geoffcloudModules;
      };

      # the same workloads on the Onidel VM, the way back until its plan is cancelled
      nixosConfigurations.geoffcloud-onidel = nixpkgs.lib.nixosSystem {
        system = "x86_64-linux";
        modules = workloadModules ++ [
          ./hosts/geoffcloud/onidel.nix
          ./hosts/geoffcloud/disko.nix
        ];
      };

      # the OVH server's staging system, with no workload (docs/runbooks/ovh-server.md)
      nixosConfigurations.geoffcloud-ovh-staging = nixpkgs.lib.nixosSystem {
        system = "x86_64-linux";
        modules = ovhHardwareModules ++ [
          disko.nixosModules.disko
          ./hosts/geoffcloud/base.nix
          ./hosts/geoffcloud-ovh/staging.nix
        ];
      };

      # the server at the owner's home, which runs agents' imps
      nixosConfigurations.geoffcloud-home = nixpkgs.lib.nixosSystem {
        system = "x86_64-linux";
        modules = [
          disko.nixosModules.disko
          imp.nixosModules.imp
          ./hosts/geoffcloud-home/configuration.nix
          ./hosts/geoffcloud-home/hardware.nix
          ./hosts/geoffcloud-home/disko.nix
          # geoffcloud's pin, so one bump moves every host
          { services.imp.image = self.nixosConfigurations.geoffcloud.config.services.imp.image; }
        ];
      };

      # bun run test:nixos builds them all. geoffcloud-onidel-eval evaluates the Onidel system, and
      # geoffcloud-ovh-eval the host config and its hardware, and geoffcloud-home-eval the home server's
      # config, and exposure
      # compares its firewall with the exposure registry (packages/topology/exposure.json), and
      # imp-pin compares the imp input's release with its imp-host image tag, and podman-network
      # compares its Podman default network with the topology. Every other
      # check reads ../scripts/src/test-utils/shell (checks/test-utils/build-shell-lib-source.nix), so they
      # build only with the repo root as the flake's source (path:.?dir=nixos); the impd-restore
      # checks boot one VM each, from checks/test-utils/build-restore-rehearsal.nix, and need KVM.
      # impd-restore-reset tests that rehearsal's own reset. tank-cloud-unlock, tank-cloud-host-secrets
      # and tank-cloud-rancher boot a VM of their own, and need KVM too, and so does
      # geoffcloud-no-pool, which boots geoffcloud's own modules with no pool disk and maps hugetlb
      # memory there, and
      # network-policy, which runs infra's egress NetworkPolicies on k3s, and
      # imp-cpu-weight, which weighs a rootful Podman container's cgroup against k3s's pods' and
      # server's and reads the container's memlock limit, and host-cgroup-cpu-vm, which reads a
      # booted VM's cgroups through node-exporter, and impd-local-health-vm, which probes a stand-in
      # impd through a DNAT from inside the probe's sandbox, and drift-check-vm, which runs the drift check's
      # unit in its own sandbox, and public-front-vm, which sends requests through the TLS front to
      # a stand-in upstream, and atc-daemon-vm, which starts the atc daemon on its gateway token as
      # the host does, and bridge-relays-vm, which switches the relays to another
      # bridge, and preview-image-vm, which starts the preview-image unit under real Podman before
      # a stand-in imp-host container exists, and agent-image-build-switch-vm, which starts the agent image
      # build while a switch recreates imp-host, and disk-read-ahead-vm, which sets a disk's read-ahead
      # through sysfs, and git-mirror-vm, which runs the git mirror service and its git daemon in a stand-in imp-host network, and
      # host-state-backup-vm, which backs up databases while a writer inserts and restores them,
      # github-mirror-vm, which mirrors the repos of a stand-in GitHub onto a ZFS pool of its own,
      # home-copy-vm, which copies an encrypted pool's datasets from one VM to another, and
      # pc-backup-vm, which backs up from a second VM over SSH to a repository on a ZFS pool. onidel-provider-vendor builds the provider's vendored Go modules, which CI's
      # checks job also runs on a Go change
      checks.x86_64-linux.geoffcloud-onidel-eval = import ./checks/geoffcloud-onidel-eval.nix {
        pkgs = nixpkgs.legacyPackages.x86_64-linux;
        geoffcloudOnidel = self.nixosConfigurations.geoffcloud-onidel;
      };
      checks.x86_64-linux.geoffcloud-ovh-eval = import ./checks/geoffcloud-ovh-eval.nix {
        pkgs = nixpkgs.legacyPackages.x86_64-linux;
        geoffcloud = self.nixosConfigurations.geoffcloud;
        staging = self.nixosConfigurations.geoffcloud-ovh-staging;
      };
      checks.x86_64-linux.geoffcloud-ovh-staging-eval = import ./checks/geoffcloud-ovh-staging-eval.nix {
        pkgs = nixpkgs.legacyPackages.x86_64-linux;
        staging = self.nixosConfigurations.geoffcloud-ovh-staging;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.geoffcloud-home-eval = import ./checks/geoffcloud-home-eval.nix {
        pkgs = nixpkgs.legacyPackages.x86_64-linux;
        geoffcloudHome = self.nixosConfigurations.geoffcloud-home;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.geoffcloud-home-pools-vm = import ./checks/geoffcloud-home-pools-vm.nix {
        inherit nixpkgs;
      };
      checks.x86_64-linux.exposure = import ./checks/exposure.nix {
        inherit nixpkgs imp;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.imp-pin = import ./checks/imp-pin.nix {
        inherit nixpkgs imp;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.podman-network = import ./checks/podman-network.nix {
        inherit nixpkgs imp;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.cloudflared-impz = import ./checks/cloudflared-impz.nix {
        inherit nixpkgs imp;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.impd-settings = import ./checks/impd-settings.nix {
        inherit nixpkgs imp;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.atc-daemon = import ./checks/atc-daemon.nix {
        inherit nixpkgs imp;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.atc-daemon-vm = import ./checks/atc-daemon-vm.nix { inherit nixpkgs; };
      checks.x86_64-linux.atc-github-token = import ./checks/atc-github-token.nix {
        inherit nixpkgs imp;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.cloud-host-firewall = import ./checks/cloud-host-firewall.nix {
        inherit nixpkgs imp;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.git-mirror = import ./checks/git-mirror.nix { inherit nixpkgs imp; };
      checks.x86_64-linux.git-mirror-vm = import ./checks/git-mirror-vm.nix { inherit nixpkgs; };
      checks.x86_64-linux.github-mirror-vm = import ./checks/github-mirror-vm.nix { inherit nixpkgs; };
      checks.x86_64-linux.pc-backup-vm = import ./checks/pc-backup-vm.nix { inherit nixpkgs; };
      checks.x86_64-linux.host-state-backup = import ./checks/host-state-backup.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.host-state-backup-vm = import ./checks/host-state-backup-vm.nix {
        inherit nixpkgs;
      };
      checks.x86_64-linux.home-copy-vm = import ./checks/home-copy-vm.nix { inherit nixpkgs; };
      checks.x86_64-linux.preview = import ./checks/preview.nix { inherit nixpkgs imp; };
      checks.x86_64-linux.geoffcloud-spend-cap = import ./checks/geoffcloud-spend-cap.nix {
        pkgs = nixpkgs.legacyPackages.x86_64-linux;
        inherit imp;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.model-gateway = import ./checks/model-gateway.nix {
        inherit nixpkgs imp;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.public-front = import ./checks/public-front.nix { inherit nixpkgs imp; };
      checks.x86_64-linux.public-front-vm = import ./checks/public-front-vm.nix { inherit nixpkgs; };
      checks.x86_64-linux.bridge-relays = import ./checks/bridge-relays.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.bridge-relays-vm = import ./checks/bridge-relays-vm.nix {
        inherit nixpkgs;
      };
      checks.x86_64-linux.preview-image-vm = import ./checks/preview-image-vm.nix {
        inherit nixpkgs;
      };
      checks.x86_64-linux.impd-db-tools = import ./checks/impd-db-tools.nix { inherit nixpkgs imp; };
      checks.x86_64-linux.test-utils = import ./checks/test-utils-check.nix {
        pkgs = nixpkgs.legacyPackages.x86_64-linux;
        inherit imp;
      };
      checks.x86_64-linux.impd-local-health = import ./checks/impd-local-health.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.impd-service-clients = import ./checks/impd-service-clients.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.host-build-lag = import ./checks/host-build-lag.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.boxxy-skills = import ./checks/boxxy-skills.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.agent-image-build = import ./checks/agent-image-build.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.agent-image-build-switch-vm = import ./checks/agent-image-build-switch-vm.nix {
        inherit nixpkgs;
      };
      checks.x86_64-linux.host-cgroup-cpu = import ./checks/host-cgroup-cpu.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.nvme-health = import ./checks/nvme-health.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.host-cgroup-cpu-vm = import ./checks/host-cgroup-cpu-vm.nix {
        inherit nixpkgs;
      };
      checks.x86_64-linux.impd-local-health-vm = import ./checks/impd-local-health-vm.nix {
        inherit nixpkgs;
      };
      checks.x86_64-linux.disk-read-ahead-vm = import ./checks/disk-read-ahead-vm.nix {
        inherit nixpkgs;
      };
      checks.x86_64-linux.onidel-provider-vendor = import ./checks/onidel-provider-vendor.nix {
        pkgs = nixpkgs.legacyPackages.x86_64-linux;
      };
      checks.x86_64-linux.drift-check = import ./checks/drift-check.nix { inherit nixpkgs imp; };
      checks.x86_64-linux.drift-check-vm = import ./checks/drift-check-vm.nix { inherit nixpkgs; };
      checks.x86_64-linux.impd-restore = import ./checks/impd-restore.nix { inherit nixpkgs imp; };
      checks.x86_64-linux.impd-restore-boundaries = import ./checks/impd-restore-boundaries.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.impd-restore-saved-failures = import ./checks/impd-restore-saved-failures.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.impd-restore-roll-back = import ./checks/impd-restore-roll-back.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.impd-restore-reset = import ./checks/impd-restore-reset.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.imp-dataset-key = import ./checks/imp-dataset-key.nix {
        inherit nixpkgs imp;
      };
      checks.x86_64-linux.tank-cloud-unlock = import ./checks/tank-cloud-unlock.nix {
        inherit nixpkgs;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.tank-cloud-host-secrets = import ./checks/tank-cloud-host-secrets.nix {
        inherit nixpkgs imp;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.tank-cloud-rancher = import ./checks/tank-cloud-rancher.nix {
        inherit nixpkgs;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.network-policy = import ./checks/network-policy.nix {
        inherit nixpkgs;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.imp-cpu-weight = import ./checks/imp-cpu-weight.nix {
        inherit nixpkgs;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
      checks.x86_64-linux.geoffcloud-no-pool = import ./checks/geoffcloud-no-pool.nix {
        inherit nixpkgs geoffcloudModules;
        geoffcloud = self.nixosConfigurations.geoffcloud;
      };
    };
}
