export interface MockSwitchCallsOptions {
  // The destination the switch reaches.
  readonly host: string;

  // The HOME whose known_hosts file the copy mounts.
  readonly home: string;

  // The pinned image docker runs nix in.
  readonly nixImage: string;

  // The address the runner's getent gives the host's name, which the copy puts in its container's
  // hosts file.
  readonly hostAddress?: string;

  // The SWITCH_TARGET of the switch; unset: geoffcloud.
  readonly target?: 'geoffcloud' | 'geoffcloud-home';

  // The textfile folder that the built commit's topology names; unset: /var/lib/node-exporter/textfile.
  readonly textfileDir?: string;
}

// The calls a host switch makes, each as its program and arguments. The snapshot folder that the
// build mounts reads as SNAPSHOT. An ssh call's fifth word starts the command it sends.
export function buildMockSwitchCalls(options: MockSwitchCallsOptions) {
  const target = options.target ?? 'geoffcloud';
  const home = target === 'geoffcloud-home';
  const built = `/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nixos-system-${target}-26.05.test`;
  const nixStore = `${target}-nix-store:/nix`;
  const ssh = (command: string) => ['ssh', '-o', 'BatchMode=yes', options.host, command];
  const run = ['docker', 'run', '--rm', '--network', 'host', '-v', nixStore];
  const hostAddress = options.hostAddress ?? '100.64.0.2';
  const destination = options.host.replace(/^ssh:\/\//u, '');
  const hostName = destination.replace(/^.*@/u, '').replace(/:.*$/u, '');
  const nixie = ssh('k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health');

  const images = ssh(
    "podman exec imp-host sh -c 'if impz create --help > /dev/null 2>&1; then impz info; else impz info --json; fi'",
  );

  const manifest = ssh('k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie sandbox-manifest');

  // the start of check-imp-start.sh's imp, elastic with one 128 MiB slot to grow into
  const buildStartImp = (image: string, memoryMib: number) =>
    ssh(
      `podman exec imp-host sh -c 'n=switch-check-$(date +%s); new=new; rm=rm; grow=; if impz create --help > /dev/null 2>&1; then new=create; rm=remove; grow="--max-memory ${String(memoryMib + 128)}"; fi; timeout -k 5 30 impz $new $n --image ${image} --memory ${String(memoryMib)} $grow --policy none --no-backup > /dev/null && timeout -k 5 30 impz exec $n -- true; s=$?; timeout -k 5 30 impz $rm $n > /dev/null || s=1; exit $s'`,
    );

  const startImp = home
    ? buildStartImp('agent', 512)
    : buildStartImp('nixie-model-guest-0123456789ab', 512);

  const atcDaemon = ssh(
    "tries=0; until [ -n \"$(ss -Hltn 'sport = :8415')\" ] || [ $tries -ge 20 ]; do tries=$((tries + 1)); sleep 3; done; systemctl is-active atc-daemon.service; ss -Hltn 'sport = :8415' | wc -l",
  );

  const mounts = [
    ['ssh', '-o', 'BatchMode=yes', options.host, 'mountpoint', '-q', '/boot'],
    ['ssh', '-o', 'BatchMode=yes', options.host, 'mountpoint', '-q', '/boot-fallback'],
  ];

  const impdAnswers = ssh('podman exec imp-host impz info > /dev/null');

  const pool = ssh(
    String.raw`sysctl -n vm.nr_hugepages; sed -n 's/^vm\.nr_hugepages=//p' /etc/sysctl.d/60-nixos.conf`,
  );

  // the systemd-run of host/activate-system.sh, its arguments quoted as printf %q quotes them
  const activationOf = (args: readonly string[]) => {
    const quoted = args.map((arg) => (arg === '' ? "''" : arg)).join(' ');
    const environment = `TEXTFILE_DIR=${options.textfileDir ?? '/var/lib/node-exporter/textfile'} ${home ? 'IMPD_DATASET=fast/imp ' : ''}`;
    const passed = `-E TEXTFILE_DIR ${home ? '-E IMPD_DATASET ' : ''}`;
    const onFailure = home ? '' : '-p OnFailure=switch-geoffcloud-alert.service ';

    return ssh(
      `script="$(cat)"; since="$(date +%s)"; ${environment}NIXOS_INSTALL_BOOTLOADER=0 systemd-run -E PATH -E LOCALE_ARCHIVE -E NIXOS_INSTALL_BOOTLOADER -E NIXOS_NO_CHECK ${passed}--collect --no-ask-password --wait --quiet --service-type=exec --unit=switch-geoffcloud ${onFailure}bash -c "$script" activate-system ${quoted} ; status=$?; journalctl --sync; journalctl -q -o cat --since "@$since" _SYSTEMD_UNIT=switch-geoffcloud.service >&2; exit "$status"`,
    );
  };

  return {
    built,
    hostAddress,

    inspectImage: ['docker', 'image', 'inspect', '--format', '{{.Id}}', options.nixImage],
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
      `path:.?dir=nixos#nixosConfigurations.${target}.config.system.build.toplevel`,
    ],

    resolve: ['getent', 'ahostsv4', hostName],
    copy: [
      'docker',
      'run',
      '--rm',
      '--network',
      'host',
      '--add-host',
      `${hostName}:${hostAddress}`,
      '-v',
      nixStore,
      '-v',
      `${options.home}/.ssh/known_hosts:/etc/ssh/ssh_known_hosts:ro`,
      '-e',
      'NIX_SSHOPTS=-o BatchMode=yes',
      options.nixImage,
      'nix',
      '--extra-experimental-features',
      'nix-command',
      'copy',
      '--to',
      `ssh://${destination}`,
      built,
    ],
    nixie,
    images,
    pool,
    manifest,
    startImp,
    buildStartImp,
    atcDaemon,

    // the home server's boot partitions, checked before the activation
    mounts,
    impdAnswers,
    topUpPool: (pages: number) =>
      ssh(`echo 1 > /proc/sys/vm/compact_memory && sysctl -q -w vm.nr_hugepages=${pages}`),

    // what runs after an activation and before its checks
    settle: home ? [impdAnswers, pool] : [impdAnswers],

    // the health checks that run before and after the activation
    checks: home ? [images, pool, startImp, atcDaemon] : [nixie, images, pool, manifest, startImp],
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
    copyDatabase: (commit: string) =>
      ssh(
        `${home ? 'COPY_IMPD_DB_ALLOW_UNMOUNTED=1 ' : ''}copy-impd-db-host pre-${commit.slice(0, 7)}`,
      ),

    // the activation of the built system for the commit, with the commit the host must record and the
    // copy of impd's database that the switch took, if any
    activation: (commit: string, expected = '', copy?: string) =>
      activationOf([built, commit, expected, ...(copy === undefined ? [] : [copy])]),
    rollback: (commit: string) => activationOf(['--roll-back', built, commit]),
  };
}
