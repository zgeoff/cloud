import { expect, test } from 'bun:test';
import { buildMockAlertFeedDeploymentFiles } from './build-mock-alert-feed-deployment-files.ts';

test("it gives a deployment entry with a source on the alert feed's event, and its prompt", () => {
  const files = buildMockAlertFeedDeploymentFiles();

  expect({
    paths: Object.keys(files).toSorted(),
    source: files['deployment.ts']?.includes('on: alertFiring'),
  }).toStrictEqual({ paths: ['deployment.ts', 'prompts/fix.md'], source: true });
});
