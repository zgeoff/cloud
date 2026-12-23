export interface StubGeoffcloudScenario {
  readonly manifest: string;
  readonly impdAddresses: readonly string[];
  readonly nodeAddresses: readonly string[];
  readonly podAddress: string;
  readonly serviceAddress: string;

  // each `<address>:<port>` the host's probe, and the sandbox's probe, connects to
  readonly hostReaches: readonly string[];
  readonly sandboxReaches: readonly string[];

  readonly page: string;

  readonly createExitCode: number;

  // whether impz has the commands of the release after 9.0.0-rc.7; false when omitted
  readonly hasRenamedImpz?: boolean;
}

interface RemoteResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface StubGeoffcloud {
  readonly runRemote: (command: string) => Promise<RemoteResult>;

  readonly commands: readonly string[];

  readonly sandboxes: ReadonlySet<string>;
}

export function buildStubGeoffcloud(scenario: StubGeoffcloudScenario): StubGeoffcloud {
  const commands: string[] = [];

  const sandboxes = new Set<string>();

  return {
    runRemote: (command) => {
      commands.push(command);

      return Promise.resolve(buildAnswer({ scenario, sandboxes }, command));
    },
    commands,
    sandboxes,
  };
}

interface StubState {
  readonly scenario: StubGeoffcloudScenario;
  readonly sandboxes: Set<string>;
}

const reads: Record<string, (scenario: StubGeoffcloudScenario) => string> = {
  'k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie sandbox-manifest': (scenario) =>
    scenario.manifest,
  'getent ahosts dash.impz.geoff.cloud': (scenario) =>
    scenario.impdAddresses
      .flatMap((address) => [`${address} STREAM dash.impz.geoff.cloud`, `${address} DGRAM`])
      .join('\n'),
  [`k3s kubectl get nodes -o jsonpath='{.items[*].status.addresses[?(@.type=="InternalIP")].address} {.items[*].status.addresses[?(@.type=="ExternalIP")].address}'`]:
    (scenario) => scenario.nodeAddresses.join(' '),
  'k3s kubectl -n nixie get pod nixie-0 -o jsonpath={.status.podIP}': (scenario) =>
    scenario.podAddress,
  'k3s kubectl -n nixie get service nixie -o jsonpath={.spec.clusterIP}': (scenario) =>
    scenario.serviceAddress,
};

const hostProbe =
  /^timeout 5 bash -c 'exec 3<>\/dev\/tcp\/(?<host>[^/]+)\/(?<port>\d+)' 2>\/dev\/null; echo probe-exit:\$\?$/u;

function buildAnswer(state: StubState, command: string): RemoteResult {
  const stdoutOf = reads[command];

  if (stdoutOf !== undefined) {
    return { exitCode: 0, stdout: stdoutOf(state.scenario), stderr: '' };
  }

  const renamed = state.scenario.hasRenamedImpz === true;

  if (command === 'podman exec imp-host impz create --help') {
    return renamed
      ? { exitCode: 0, stdout: 'Create an imp\n', stderr: '' }
      : { exitCode: 2, stdout: '', stderr: 'impz: unknown command create\n' };
  }

  const impCall = renamed
    ? /^podman exec imp-host impz (?<verb>create|exec|remove) (?<name>\S+)/u
    : /^podman exec imp-host impz (?<verb>new|exec|rm) (?<name>\S+)/u;

  const imp = impCall.exec(command)?.groups;

  if (imp === undefined) {
    return buildProbeAnswer(state.scenario.hostReaches, hostProbe.exec(command)?.groups, command);
  }

  return buildImpAnswer(state, { verb: imp['verb'] ?? '', name: imp['name'] ?? '', command });
}

function buildProbeAnswer(
  reaches: readonly string[],
  probe: Readonly<Record<string, string>> | undefined,
  command: string,
): RemoteResult {
  if (probe === undefined) {
    return { exitCode: 97, stdout: '', stderr: `unexpected: ${command}` };
  }

  const reached = reaches.includes(`${probe['host']}:${probe['port']}`);

  // an unreached address times out with 124, as a dropped connection does
  return { exitCode: 0, stdout: `probe-exit:${reached ? 0 : 124}\n`, stderr: '' };
}

interface ImpCall {
  readonly verb: string;
  readonly name: string;
  readonly command: string;
}

const sandboxProbe =
  /^podman exec imp-host impz exec \S+ -- bash -c 'timeout 5 bash -c '\\''exec 3<>\/dev\/tcp\/(?<host>[^/]+)\/(?<port>\d+)'\\'' 2>\/dev\/null; echo probe-exit:\$\?'$/u;

const pageFetch =
  /^podman exec imp-host impz exec \S+ -- bash -c '\/usr\/local\/bin\/bun -e '\\''const page = await fetch\("https:\/\/example\.com\/"\); .*'\\'''$/u;

function buildImpAnswer(state: StubState, call: ImpCall): RemoteResult {
  if (call.verb === 'new' || call.verb === 'create') {
    return buildCreateAnswer(state, call);
  }

  if (!state.sandboxes.has(call.name)) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: buildRefusal(state, 'NOT_FOUND', `no imp named ${call.name}`),
    };
  }

  if (call.verb === 'rm' || call.verb === 'remove') {
    state.sandboxes.delete(call.name);

    return { exitCode: 0, stdout: '', stderr: '' };
  }

  return pageFetch.test(call.command)
    ? { exitCode: 0, stdout: state.scenario.page, stderr: '' }
    : buildProbeAnswer(
        state.scenario.sandboxReaches,
        sandboxProbe.exec(call.command)?.groups,
        call.command,
      );
}

function buildCreateAnswer(state: StubState, call: ImpCall): RemoteResult {
  if (!/ --image nixie-fetch-[\da-f]{12} --policy public --memory 192$/u.test(call.command)) {
    return { exitCode: 97, stdout: '', stderr: `unexpected: ${call.command}` };
  }

  if (state.scenario.createExitCode !== 0) {
    return {
      exitCode: state.scenario.createExitCode,
      stdout: '',
      stderr: buildRefusal(state, 'NOT_FOUND', 'no image by that name'),
    };
  }

  state.sandboxes.add(call.name);

  return { exitCode: 0, stdout: `${call.name} running\n`, stderr: '' };
}

function buildRefusal(state: StubState, code: string, message: string): string {
  return state.scenario.hasRenamedImpz === true
    ? `${JSON.stringify({ error: { kind: 'refused', code, message } })}\n`
    : `impz: ${message}\n`;
}
