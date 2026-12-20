import type { StubAnswer, StubCall, StubHandler } from './build-stub-runner.ts';

// Stands in for the docker calls that publish-image.ts makes against ghcr.io, checked against
// docker 29.8.2 and buildx 0.37.1, as build-stub-release-docker.ts is. A dropped connection answers
// as the push of Main run 50627530944 did: `failed to do request: Head "<url>": EOF`.
export type RegistryCallKind = 'login' | 'manifest' | 'imagetools' | 'push';

export interface StubPublishDockerScenario {
  // the images the local daemon holds, by name
  readonly localImages: readonly string[];

  // the tags the registry already holds, as <repository>:<tag>, and the digest each names
  readonly published?: Readonly<Record<string, string>>;

  // the digest the registry gives a tag that the stand-in pushes
  readonly pushedDigest: string;

  // how many of the first calls of each kind lose the connection to ghcr.io
  readonly dropped?: Readonly<Partial<Record<RegistryCallKind, number>>>;

  // how many of the first pushes hang until their timeout stops them; each moves time on by the
  // timeout it was given
  readonly hungPushes?: number;
  readonly elapse?: (durationMs: number) => void;
}

export interface StubPublishDocker {
  readonly answer: StubHandler;
}

export function buildStubPublishDocker(scenario: StubPublishDockerScenario): StubPublishDocker {
  const drops = new Map<RegistryCallKind, number>(
    Object.entries(scenario.dropped ?? {}).flatMap(([kind, count]) =>
      isRegistryCallKind(kind) ? [[kind, count]] : [],
    ),
  );

  const state = {
    hungPushes: scenario.hungPushes ?? 0,
    tagged: new Set<string>(),
    pushed: new Set<string>(),
  };

  // counts the call against the scenario's drops of its kind
  const shouldDrop = (kind: RegistryCallKind): boolean => {
    const left = drops.get(kind) ?? 0;

    drops.set(kind, Math.max(0, left - 1));

    return left > 0;
  };

  return {
    answer: (call) => {
      const kind = findRegistryCallKind(call);

      if (kind !== undefined && shouldDrop(kind)) {
        return buildDroppedAnswer(call);
      }

      return call.argv[0] === 'docker' ? buildDockerAnswer(scenario, state, call) : undefined;
    },
  };
}

function isRegistryCallKind(kind: string): kind is RegistryCallKind {
  return kind === 'login' || kind === 'manifest' || kind === 'imagetools' || kind === 'push';
}

function findRegistryCallKind(call: StubCall): RegistryCallKind | undefined {
  const [tool, verb, object] = call.argv;

  if (tool !== 'docker') {
    return undefined;
  }

  if (verb === 'buildx' && object === 'imagetools') {
    return 'imagetools';
  }

  return verb === 'login' || verb === 'manifest' || verb === 'push' ? verb : undefined;
}

function buildDroppedAnswer(call: StubCall): StubAnswer {
  const ref = call.argv.at(-1) ?? '';
  const repository = ref.replace(/^ghcr\.io\//u, '').replace(/[:@].*$/u, '');

  const url =
    call.argv[1] === 'login'
      ? 'https://ghcr.io/v2/'
      : `https://ghcr.io/v2/${repository}/blobs/sha256:${'0'.repeat(64)}`;

  return { exitCode: 1, stderr: `failed to do request: Head "${url}": EOF\n` };
}

interface DockerState {
  hungPushes: number;
  readonly tagged: Set<string>;
  readonly pushed: Set<string>;
}

function buildDockerAnswer(
  scenario: StubPublishDockerScenario,
  state: DockerState,
  call: StubCall,
): StubAnswer | undefined {
  const command = call.argv.join(' ');
  const ref = call.argv.at(-1) ?? '';
  const published = scenario.published?.[ref];

  if (/^docker login ghcr\.io -u \S+ --password-stdin$/u.test(command)) {
    return call.stdin === ''
      ? {
          exitCode: 1,
          stderr: 'Error: Cannot perform an interactive login from a non TTY device\n',
        }
      : { stdout: 'Login Succeeded\n' };
  }

  if (/^docker manifest inspect \S+$/u.test(command)) {
    return published === undefined
      ? { exitCode: 1, stderr: `no such manifest: ${ref}\n` }
      : { stdout: `{"schemaVersion":2,"digest":"${published}"}\n` };
  }

  if (/^docker buildx imagetools inspect --format \{\{\.Manifest\.Digest\}\} \S+$/u.test(command)) {
    return published === undefined
      ? { exitCode: 1, stderr: `ERROR: ${ref}: not found\n` }
      : { stdout: `${published}\n` };
  }

  if (/^docker tag \S+ \S+$/u.test(command)) {
    return buildTagAnswer(scenario, state, call.argv[2] ?? '', ref);
  }

  if (/^docker push \S+$/u.test(command)) {
    return buildPushAnswer(scenario, state, call, ref);
  }

  if (/^docker inspect --format \{\{index \.RepoDigests 0\}\} \S+$/u.test(command)) {
    return state.pushed.has(ref)
      ? { stdout: `${ref.replace(/:[^:/]+$/u, '')}@${scenario.pushedDigest}\n` }
      : {
          exitCode: 1,
          stderr:
            'template: :1:2: executing "" at <index .RepoDigests 0>: error calling index: index out of range: 0\n',
        };
  }

  return undefined;
}

function buildTagAnswer(
  scenario: StubPublishDockerScenario,
  state: DockerState,
  local: string,
  ref: string,
): StubAnswer {
  if (!scenario.localImages.includes(local)) {
    return { exitCode: 1, stderr: `Error response from daemon: No such image: ${local}:latest\n` };
  }

  state.tagged.add(ref);

  return {};
}

function buildPushAnswer(
  scenario: StubPublishDockerScenario,
  state: DockerState,
  call: StubCall,
  ref: string,
): StubAnswer {
  if (!state.tagged.has(ref)) {
    return { exitCode: 1, stderr: `An image does not exist locally with the tag: ${ref}\n` };
  }

  if (state.hungPushes > 0) {
    state.hungPushes -= 1;
    scenario.elapse?.(call.options.timeoutMs ?? 0);

    // run-process.ts stops a child at its timeout with SIGTERM, which bash reports as 128 + 15
    return { exitCode: 143, timedOut: true };
  }

  state.pushed.add(ref);

  return {
    stdout: `${ref.split(':').at(-1) ?? ''}: digest: ${scenario.pushedDigest} size: 1609\n`,
  };
}
