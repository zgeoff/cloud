import { expect, test } from 'bun:test';
import { buildMockAlertFeedDeploymentFiles } from './build-mock-alert-feed-deployment-files.ts';

test("it gives a deployment entry with a source on the alert feed's event, and its prompt", () => {
  expect(buildMockAlertFeedDeploymentFiles()).toStrictEqual({
    'deployment.ts': expect.toSatisfy((text: string) =>
      text.includes(
        "import { alertFeedPlugin, alertFiring, alertKey } from '@zgeoff/boxxy-alert-feed';",
      ),
    ),
    'prompts/fix.md': 'Fix {{ title }}.\n',
  });
});
