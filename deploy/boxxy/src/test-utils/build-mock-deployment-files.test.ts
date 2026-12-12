import { expect, test } from 'bun:test';
import { buildMockDeploymentFiles } from './build-mock-deployment-files.ts';

test('it gives a deployment entry whose agent recipe names the tools passed in, and its prompt', () => {
  const files = buildMockDeploymentFiles(['Read', 'Bash']);

  expect({
    paths: Object.keys(files).toSorted(),
    names: files['deployment.ts']?.includes('tools: ["Read","Bash"]'),
  }).toStrictEqual({ paths: ['deployment.ts', 'prompts/build.md'], names: true });
});
