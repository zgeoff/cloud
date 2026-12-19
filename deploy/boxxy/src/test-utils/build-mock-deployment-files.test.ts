import { expect, test } from 'bun:test';
import { buildMockDeploymentFiles } from './build-mock-deployment-files.ts';

test('it gives a deployment entry whose agent recipe names the tools passed in, and its prompt', () => {
  const files = buildMockDeploymentFiles(['Read', 'Bash']);

  expect({
    paths: Object.keys(files).toSorted(),
    names: files['deployment.ts']?.includes('tools: ["Read","Bash"]'),
  }).toStrictEqual({ paths: ['deployment.ts', 'prompts/build.md'], names: true });
});

test('it gives a deployment whose agent recipe runs on the atc-session worker, and pins its skills at the ref passed in', () => {
  const files = buildMockDeploymentFiles(['Read'], 'main');

  expect({
    worker: files['deployment.ts']?.includes('worker: atcSession'),
    pin: files['deployment.ts']?.includes("ref: 'main'"),
  }).toStrictEqual({ worker: true, pin: true });
});
