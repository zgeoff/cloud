export interface MockSwitchCallsOptions {
  // The destination the switch reaches.
  readonly host: string;

  // The HOME whose known_hosts file the copy mounts.
  readonly home: string;

  // The pinned image docker runs nix in.
  readonly nixImage: string;
}

// The calls a host switch makes, each as its program and arguments. The snapshot folder that the
// build mounts reads as SNAPSHOT. An ssh call's fifth word starts the command it sends.
export function buildMockSwitchCalls(options: MockSwitchCallsOptions) {
  const built = '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-geoffcloud-26.05.test';
  const ssh = (command: string) => ['ssh', '-o', 'BatchMode=yes', options.host, command];
  const run = ['docker', 'run', '--rm', '--network', 'host', '-v', 'geoffcloud-nix-store:/nix'];

  // the address a test's getent gives the host's name, which the copy puts in its container's hosts
  // file
  const hostAddress = '100.64.0.2';

  // the host's name, as the switch takes it from user@host or ssh://user@host:port; an IPv4
  // address has no lookup
  const hostName = options.host
    .replace(/^ssh:\/\//u, '')
    .replace(/^.*@/u, '')
    .replace(/:.*$/u, '');

  const isAddress = /^[0-9.]+$/u.test(hostName);
  const addHost = isAddress ? [] : ['--add-host', `${hostName}:${hostAddress}`];
  const nixie = ssh('k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health');

  const images = ssh(
    "podman exec imp-host sh -c 'if impz create --help > /dev/null 2>&1; then impz info; else impz info --json; fi'",
  );

  const manifest = ssh('k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie sandbox-manifest');

  const startImp = ssh(
    "podman exec imp-host sh -c 'n=switch-check-$(date +%s); new=new; rm=rm; if impz create --help > /dev/null 2>&1; then new=create; rm=remove; fi; timeout -k 5 30 impz $new $n --image nixie-fetch-0123456789ab --memory 192 --policy none --no-backup > /dev/null && timeout -k 5 30 impz exec $n -- true; s=$?; timeout -k 5 30 impz $rm $n > /dev/null || s=1; exit $s'",
  );

  const pool = ssh(
    String.raw`sysctl -n vm.nr_hugepages; sed -n 's/^vm\.nr_hugepages=//p' /etc/sysctl.d/60-nixos.conf`,
  );

  // the systemd-run of host/activate-system.sh, its arguments quoted as printf %q quotes them
  const activationOf = (args: readonly string[]) => {
    const quoted = args.map((arg) => (arg === '' ? "''" : arg)).join(' ');

    return ssh(
      `script="$(cat)"; since="$(date +%s)"; NIXOS_INSTALL_BOOTLOADER=0 systemd-run -E PATH -E LOCALE_ARCHIVE -E NIXOS_INSTALL_BOOTLOADER -E NIXOS_NO_CHECK --collect --no-ask-password --wait --quiet --service-type=exec --unit=switch-geoffcloud -p OnFailure=switch-geoffcloud-alert.service bash -c "$script" activate-system ${quoted} ; status=$?; journalctl --sync; journalctl -q -o cat --since "@$since" _SYSTEMD_UNIT=switch-geoffcloud.service >&2; exit "$status"`,
    );
  };

  return {
    built,
    hostAddress,
    build: [
      ...run,
      '-v',
      'SNAPSHOT:/src:ro',
      '-w',
      '/src',
      options.nixImage,
      'nix',
      '--extra-experimental-features',
      'nix-command flakes',
      'build',
      '--no-link',
      '--print-out-paths',
      'path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel',
    ],

    // the runner's lookup of the host's name before the copy, none for an IPv4 address
    resolve: isAddress ? [] : [['getent', 'ahostsv4', hostName]],
    copy: [
      'docker',
      'run',
      '--rm',
      '--network',
      'host',
      ...addHost,
      '-v',
      'geoffcloud-nix-store:/nix',
      '-v',
      `${options.home}/.ssh/known_hosts:/root/.ssh/known_hosts:ro`,
      '-e',
      'NIX_SSHOPTS=-o BatchMode=yes',
      options.nixImage,
      'nix',
      '--extra-experimental-features',
      'nix-command',
      'copy',
      '--to',
      `ssh://${options.host}`,
      built,
    ],
    nixie,
    images,
    pool,
    manifest,
    startImp,

    // the health checks that run before and after the activation
    checks: [nixie, images, pool, manifest, startImp],
    access: ssh('true'),
    readCurrent: [...ssh('readlink'), '/run/current-system'],
    listFailedUnits: [...ssh('systemctl'), '--failed', '--no-legend', '--plain'],
    readRunningManifest: ssh('bash -s -- /run/current-system'),
    readNewManifest: ssh(`bash -s -- '${built}'`),
    listImps: ssh(
      "podman exec imp-host sh -c 'if impz list --help >/dev/null 2>&1; then impz list --builders; else impz ls --json --builders; fi'",
    ),
    readImpPages: ssh(
      String.raw`podman exec imp-host sh -c 'cd /var/lib/imp/imps && for d in *; do s=4K; v=4K; grep -qs "\"hugePages\": \"2M\"" "$d/snapshot/meta.json" && s=2M; grep -qs "\"hugePages\": \"2M\"" "$d/vm.json" && v=2M; echo "$d $s $v"; done'`,
    ),
    impStop: (name: string) => ssh(`podman exec imp-host impz stop ${name}`),

    // the copy of impd's database before a switch to the commit
    copyDatabase: (commit: string) => ssh(`copy-impd-db-host pre-${commit.slice(0, 7)}`),

    // the activation of the built system for the commit, with the commit the host must record and the
    // copy of impd's database that the switch took, if any
    activation: (commit: string, expected = '', copy?: string) =>
      activationOf([built, commit, expected, ...(copy === undefined ? [] : [copy])]),
    rollback: (commit: string) => activationOf(['--roll-back', built, commit]),
  };
}
