import { readFileSync, statSync } from 'node:fs';
import { findJSONField } from '../../find-json-field.ts';
import type { StubAnswer, StubCall, StubHandler } from './build-stub-runner.ts';

interface StubJobCondition {
  readonly type: string;
  readonly status: string;
  readonly reason?: string;
}

export interface StubKubectlJobOptions {
  // the name the Job's generateName gives it
  readonly jobName: string;

  // the Job's conditions at each get, in turn; the last stays once the list runs out
  readonly conditions: readonly (readonly StubJobCondition[])[];
  readonly logs: string;

  // the Job reads, counted from 0, from which the Job reports its pod ready
  readonly readyFromGet?: number;

  // the Job's activeDeadlineSeconds, which each get reports when set
  readonly deadlineSeconds?: number;

  // what logs --follow streams; when breakError is set, the stream ends on that error
  readonly followedLog?: { readonly stdout: string; readonly breakError?: string };

  // when set, the Job's deadline passed, so its pod and the pod's log are gone
  readonly isPodGone?: boolean;
  readonly configMaps?: readonly string[];

  // the ConfigMap deletes, counted from 0, that the API server refuses as Forbidden
  readonly refusedDeletes?: readonly number[];

  // when set, the API server refuses the Job's create with this error
  readonly jobRefusal?: string;

  // the Job reads, counted from 0, that the API server times out; a refused read uses no condition
  readonly refusedGets?: readonly number[];
}

interface KubeconfigRead {
  readonly text: string;
  readonly mode: number;
}

export interface StubKubectlJob {
  readonly handler: StubHandler;
  readonly configMaps: ReadonlySet<string>;
  readonly createdObjects: readonly unknown[];

  // the file KUBECONFIG names, as each kubectl call found it
  readonly kubeconfigs: readonly KubeconfigRead[];
}

// kubectl 1.34's answers for the calls a Job run makes: delete --ignore-not-found prints nothing
// for a missing object, create prints `<kind>/<name> created` or with --output name only
// `<kind>/<name>`, and a create of a name that exists exits 1 with AlreadyExists
export function buildStubKubectlJob(options: Readonly<StubKubectlJobOptions>): StubKubectlJob {
  const configMaps = new Set(options.configMaps);

  const createdObjects: unknown[] = [];
  const kubeconfigs: KubeconfigRead[] = [];
  let gets = 0;
  let deletes = 0;
  let reads = 0;

  const answer = (call: StubCall): StubAnswer | undefined => {
    const [command, verb, ...rest] = call.argv;

    if (command !== 'kubectl') {
      return undefined;
    }

    const kubeconfig = call.options.env?.['KUBECONFIG'];

    if (kubeconfig !== undefined) {
      kubeconfigs.push({
        text: readFileSync(kubeconfig, 'utf8'),
        mode: statSync(kubeconfig).mode % 0o1000,
      });
    }

    if (verb === 'delete' && rest[0] === 'configmap' && rest[1] !== undefined) {
      const deleteIndex = deletes;

      deletes += 1;

      if (options.refusedDeletes?.includes(deleteIndex) === true) {
        return {
          exitCode: 1,
          stderr: `Error from server (Forbidden): configmaps "${rest[1]}" is forbidden: User "deploy" cannot delete resource "configmaps" in API group "" in the namespace "nixie"\n`,
        };
      }

      const isHeld = configMaps.delete(rest[1]);

      return { stdout: isHeld ? `configmap "${rest[1]}" deleted\n` : '' };
    }

    if (verb === 'create') {
      return createObject(call, { configMaps, createdObjects, options });
    }

    if (verb === 'get' && rest.includes(`job.batch/${options.jobName}`)) {
      const readIndex = reads;

      reads += 1;

      if (options.refusedGets?.includes(readIndex) === true) {
        return {
          exitCode: 1,
          stderr: `Error from server (InternalError): an error on the server ("etcdserver: request timed out") has prevented the request from succeeding (get jobs.batch ${options.jobName})\n`,
        };
      }

      const conditions = options.conditions[Math.min(gets, options.conditions.length - 1)] ?? [];
      const ready = options.readyFromGet !== undefined && gets >= options.readyFromGet ? 1 : 0;

      gets += 1;

      const spec =
        options.deadlineSeconds === undefined
          ? {}
          : { spec: { activeDeadlineSeconds: options.deadlineSeconds } };

      return { stdout: JSON.stringify({ kind: 'Job', ...spec, status: { conditions, ready } }) };
    }

    if (verb === 'logs' && rest.includes(`job.batch/${options.jobName}`)) {
      return answerLogs(rest, options);
    }

    return undefined;
  };

  return { handler: answer, configMaps, createdObjects, kubeconfigs };
}

interface StubState {
  readonly configMaps: Set<string>;
  readonly createdObjects: unknown[];
  readonly options: Readonly<StubKubectlJobOptions>;
}

function createObject(call: StubCall, state: StubState): StubAnswer {
  const object: unknown = JSON.parse(call.stdin);
  const configMaps = state.configMaps;

  state.createdObjects.push(object);

  const kind = findJSONField(object, 'kind');
  const name = findJSONField(findJSONField(object, 'metadata'), 'name');

  if (kind === 'ConfigMap' && typeof name === 'string') {
    if (configMaps.has(name)) {
      return {
        exitCode: 1,
        stderr: `Error from server (AlreadyExists): error when creating "STDIN": configmaps "${name}" already exists\n`,
      };
    }

    configMaps.add(name);

    return { stdout: `configmap/${name} created\n` };
  }

  return state.options.jobRefusal === undefined
    ? { stdout: `job.batch/${state.options.jobName}\n` }
    : { exitCode: 1, stderr: state.options.jobRefusal };
}

// what kubectl 1.35 prints for the log of a Job whose pod is gone
const podGoneError = 'error: timed out waiting for the condition\n';

function answerLogs(rest: readonly string[], options: Readonly<StubKubectlJobOptions>): StubAnswer {
  if (rest[0] === '--follow') {
    const followed = options.followedLog;

    if (followed === undefined) {
      return { exitCode: 97, stderr: 'unexpected: logs --follow\n' };
    }

    return followed.breakError === undefined
      ? { stdout: followed.stdout }
      : { exitCode: 1, stdout: followed.stdout, stderr: followed.breakError };
  }

  return options.isPodGone === true
    ? { exitCode: 1, stderr: podGoneError }
    : { stdout: options.logs };
}
