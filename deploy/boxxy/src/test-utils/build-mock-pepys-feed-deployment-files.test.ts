import { expect, test } from 'bun:test';
import { buildMockPepysFeedDeploymentFiles } from './build-mock-pepys-feed-deployment-files.ts';

test("it gives a deployment entry with a source on the pepys feed's event, and its prompt", () => {
  const files = buildMockPepysFeedDeploymentFiles();

  expect({
    paths: Object.keys(files).toSorted(),
    source: files['deployment.ts']?.includes('on: workflowFailing'),
  }).toStrictEqual({ paths: ['deployment.ts', 'prompts/triage.md'], source: true });
});
