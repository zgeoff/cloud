import { defineChex } from '@zgeoff/chex/config';

const backup = 'runs in a backup or restore container, around restic';

const agentImage =
  'runs in the agent image, to build it, boot it, start a session or launch a program';

const hostUnit = 'a NixOS unit or package of the host runs it, and Nix builds it with shellcheck';
const nixCheck = 'runs in a NixOS check, whose sandbox or VM loads no TypeScript helper';
const overSSH = "travels to the host on ssh's stdin, where there is no checkout to import from";

const hostSwitch =
  'the switch-host and switch-home jobs run it, and they install no Bun, so no code fetched at run time gets root on a host';

export default defineChex({
  shellScripts: {
    allowed: {
      'deploy/files/backup/backup.sh': backup,
      'deploy/pepys/backup/backup.sh': backup,
      'images/atc-gateway/backup/backup.sh': backup,

      'images/agent/bin/boxxy': agentImage,
      'images/agent/bin/bun.sh': agentImage,
      'images/agent/bin/chromium': agentImage,
      'images/agent/bin/noslop': agentImage,
      'images/agent/bin/stickybeak': agentImage,
      'images/agent/sbin/download-with-resume.sh': agentImage,
      'images/agent/sbin/install-checkout-packages.sh': agentImage,
      'images/agent/sbin/install-ubuntu-packages': agentImage,
      'images/agent/sbin/setup-swap.sh': agentImage,
      'images/boxxy/noslop.sh': 'a launcher of the boxxy image',
      'scripts/agent-image-check-guest.sh': 'travels into a running agent image on stdin',

      'nixos/modules/agent-image-build.sh': hostUnit,
      'nixos/modules/atc-daemon-database.sh': hostUnit,
      'nixos/modules/atc-git-credential.sh': hostUnit,
      'nixos/modules/atc-github-token.sh': hostUnit,
      'nixos/modules/boxxy-skills.sh': hostUnit,
      'nixos/modules/drift-check-record.sh': hostUnit,
      'nixos/modules/github-mirror.sh': hostUnit,
      'nixos/modules/grow-cluster-storage.sh': hostUnit,
      'nixos/modules/host-build-lag.sh': hostUnit,
      'nixos/modules/home-copy-fill.sh': hostUnit,
      'nixos/modules/home-copy-receiver.sh': hostUnit,
      'nixos/modules/home-copy-sender.sh': hostUnit,
      'nixos/modules/host-cgroup-cpu.sh': hostUnit,
      'nixos/modules/host-state-backup.sh': hostUnit,
      'nixos/modules/impd-local-health.sh': hostUnit,
      'nixos/modules/nvme-health.sh': hostUnit,
      'nixos/modules/switch-alert.sh': hostUnit,
      'nixos/packages/impd-db-tools/copy-impd-db-host.sh': hostUnit,
      'nixos/packages/impd-db-tools/restore-impd-db.sh': hostUnit,
      'scripts/copy-impd-db.sh':
        'an operator runs it, and so does the switch by hand when the imp pin moves',
      'scripts/install-imp-dns-token.sh': 'an operator runs it, and a NixOS check runs it in a VM',

      'scripts/host/activate-system.sh': overSSH,
      'scripts/host/check-atc-imp-token.sh': overSSH,
      'scripts/host/install-atc-github-app.sh': overSSH,
      'scripts/host/mint-atc-imp-token.sh': overSSH,
      'scripts/host/read-impd-health.sh': overSSH,
      'scripts/host/read-system-manifest.sh': overSSH,
      'scripts/host/write-atc-gateway-token.sh': overSSH,
      'nixos/hosts/geoffcloud-ovh/destroy-rpool.sh': overSSH,
      'nixos/hosts/geoffcloud-ovh/create-tank.sh':
        "an operator runs it on the OVH server, which keeps it in the system's store path",

      'nixos/hosts/geoffcloud-home/create-pools.sh':
        "an operator runs it on the home server, which keeps it in the system's store path",

      'scripts/alert-prod-apply.sh': hostSwitch,
      'scripts/check-atc-daemon-unit.sh': hostSwitch,
      'scripts/check-hugetlb-pool.sh': hostSwitch,
      'scripts/check-imp-pin.sh': hostSwitch,
      'scripts/check-imp-start.sh': hostSwitch,
      'scripts/check-impd-artifacts.sh': hostSwitch,
      'scripts/check-nixie-ready.sh': hostSwitch,
      'scripts/check-switch-access.sh': hostSwitch,
      'scripts/check-switch-sources.sh': hostSwitch,
      'scripts/decide-host-switch.sh': hostSwitch,
      'scripts/decide-prod-apply.sh': hostSwitch,
      'scripts/find-host-input-change.sh': hostSwitch,
      'scripts/move-deployed-host.sh': hostSwitch,
      'scripts/nix-image.sh': hostSwitch,
      'scripts/print-geoffcloud-address.sh': hostSwitch,
      'scripts/pull-image.sh': hostSwitch,
      'scripts/run-switch-step.sh': hostSwitch,
      'scripts/stop-ordinary-page-imps.sh': hostSwitch,
      'scripts/switch-geoffcloud.sh': hostSwitch,
      'scripts/switch-target.sh': hostSwitch,
      'scripts/top-up-hugetlb-pool.sh': hostSwitch,
      'scripts/wait-for-impd.sh': hostSwitch,

      'nixos/checks/test-utils/assert.sh': nixCheck,
      'nixos/checks/test-utils/start-stub-server.sh': nixCheck,
      'scripts/src/test-utils/shell/create-stub-kubectl.sh': nixCheck,
      'scripts/src/test-utils/shell/start-stub-discord-webhook.sh': nixCheck,
      'scripts/src/test-utils/shell/wait-for.sh': nixCheck,

      'scripts/run-knip.sh': 'zgeoff/tools owns it, and repo-sync copies it to each repo',
      'scripts/src/test-utils/shell/run-with-file-modes.sh':
        'wraps the shell scripts under test, so a file mode binds root',
      'scripts/src/test-utils/shell/with-fixture-images.sh': 'wraps a whole test run',
    },
  },
});
