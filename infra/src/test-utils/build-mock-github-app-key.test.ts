import { expect, test } from 'bun:test';
import { buildMockGithubAppKey } from './build-mock-github-app-key.ts';

test("it builds a multi-line key that the impz provider's check accepts", () => {
  const key = buildMockGithubAppKey();

  // the check that @impz/pulumi runs on a github-app secret's value
  const providerKeyPattern =
    /^-----BEGIN (?:RSA )?PRIVATE KEY-----\r?\n[\s\S]+\r?\n-----END (?:RSA )?PRIVATE KEY-----\s*$/u;

  expect(key.split('\n')).toHaveLength(4);
  expect(key).toMatch(providerKeyPattern);
});
