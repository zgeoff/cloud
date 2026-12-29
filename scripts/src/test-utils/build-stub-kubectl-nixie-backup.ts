import { isRecord } from '@zgeoff/std';
import { findJSONField } from '../../find-json-field.ts';
import type { StubAnswer, StubCall, StubHandler } from './build-stub-runner.ts';

interface StubNixieBackupJob {
  readonly name: string;
  readonly condition?: string;
}

export interface StubKubectlNixieBackupOptions {
  // the image of the StatefulSet's nixie container; undefined for no StatefulSet
  readonly liveImage: string | undefined;

  // the CronJob's suspend and annotations before the run
  readonly suspend?: boolean;
  readonly annotations?: Readonly<Record<string, string>>;

  // the condition of each Job that another run made, at each list of Jobs in turn
  readonly earlierJobs?: readonly (readonly StubNixieBackupJob[])[];

  // the made Job's conditions at each get, in turn; the last stays once the list runs out
  readonly outcomes?: readonly (string | undefined)[];

  // the verb and resource that the API server refuses, such as "create job"
  readonly refused?: string;
}

export interface StubKubectlNixieBackup {
  readonly handler: StubHandler;

  // the CronJob as the calls left it
  readonly cronJob: () => { readonly suspend: boolean; readonly annotations: object };
}

// kubectl 1.34's answers for the calls of the backup before a nixie update: get
// --ignore-not-found prints nothing for a missing object, and a merge patch removes an annotation
// that it sets to null
export function buildStubKubectlNixieBackup(
  options: Readonly<StubKubectlNixieBackupOptions>,
): StubKubectlNixieBackup {
  let suspend = options.suspend ?? false;
  let annotations: Record<string, string> = { ...options.annotations };
  let lists = 0;
  let gets = 0;

  const patch = (text: string) => {
    const body: unknown = JSON.parse(text);

    suspend = findJSONField(findJSONField(body, 'spec'), 'suspend') === true;

    const marks = findJSONField(findJSONField(body, 'metadata'), 'annotations');

    annotations = Object.fromEntries(
      Object.entries({ ...annotations, ...(isRecord(marks) ? marks : {}) }).flatMap(
        ([key, value]) => (typeof value === 'string' ? [[key, value]] : []),
      ),
    );
  };

  const answer = (call: StubCall): StubAnswer | undefined => {
    const [command] = call.argv;
    const [verb = '', resource = '', ...rest] = call.argv.slice(3);

    if (command !== 'kubectl') {
      return undefined;
    }

    if (options.refused === `${verb} ${resource}`) {
      return { exitCode: 1, stderr: `Error from server (Forbidden): cannot ${verb} ${resource}\n` };
    }

    if (verb === 'get' && resource === 'statefulset') {
      const image = options.liveImage;

      return {
        stdout:
          image === undefined
            ? ''
            : JSON.stringify({
                spec: { template: { spec: { containers: [{ name: 'nixie', image }] } } },
              }),
      };
    }

    if (verb === 'get' && resource === 'cronjob') {
      return { stdout: JSON.stringify({ metadata: { annotations }, spec: { suspend } }) };
    }

    if (verb === 'patch') {
      patch(rest.at(-1) ?? '');

      return { stdout: 'cronjob.batch/nixie-store-backup patched\n' };
    }

    if (verb === 'get' && resource === 'jobs') {
      const jobs = options.earlierJobs?.[Math.min(lists, options.earlierJobs.length - 1)] ?? [];

      lists += 1;

      return {
        stdout: JSON.stringify({ items: jobs.map((job) => toJob(job.name, job.condition)) }),
      };
    }

    if (verb === 'get' && resource === 'job') {
      const outcomes = options.outcomes ?? ['Complete'];
      const condition = outcomes[Math.min(gets, outcomes.length - 1)];

      gets += 1;

      return { stdout: JSON.stringify(toJob(rest[0] ?? '', condition)) };
    }

    if (verb === 'create' && resource === 'job') {
      return { stdout: 'job.batch/made created\n' };
    }

    if (verb === 'logs') {
      return { stdout: `log of ${rest.at(-1) ?? ''}\n` };
    }

    if (verb === 'delete' && resource === 'job') {
      return { stdout: 'job.batch "made" deleted\n' };
    }

    return undefined;
  };

  return { handler: answer, cronJob: () => ({ suspend, annotations }) };
}

function toJob(name: string, condition: string | undefined) {
  return {
    metadata: { name },
    status: condition === undefined ? {} : { conditions: [{ type: condition, status: 'True' }] },
  };
}
