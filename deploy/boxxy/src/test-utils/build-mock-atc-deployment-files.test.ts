import { expect, test } from 'bun:test';
import { buildMockAtcDeploymentFiles } from './build-mock-atc-deployment-files.ts';

test('it gives a deployment entry that runs its recipe on the atc-session worker, and its prompt', () => {
  const files = buildMockAtcDeploymentFiles();

  expect({
    paths: Object.keys(files).toSorted(),
    worker: files['deployment.ts']?.includes('worker: atcSession'),
  }).toStrictEqual({ paths: ['deployment.ts', 'prompts/triage.md'], worker: true });
});
