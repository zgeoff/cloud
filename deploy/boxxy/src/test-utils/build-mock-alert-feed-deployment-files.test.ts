import { expect, test } from 'bun:test';
import { buildMockAlertFeedDeploymentFiles } from './build-mock-alert-feed-deployment-files.ts';

test("it gives a deployment entry with a source on the alert feed's event, and its prompt", () => {
  expect(buildMockAlertFeedDeploymentFiles()).toStrictEqual({
    'deployment.ts': expect.toSatisfy(
      (text: string) =>
        text.includes('on: alertFiring,') && text.includes('sources: [alertFiringSource]'),
    ),
    'prompts/fix.md': 'Fix {{ title }}.\n',
  });
});
