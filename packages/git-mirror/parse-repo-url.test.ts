import { expect, test } from 'bun:test';
import { parseRepoURL } from './parse-repo-url.ts';

test.each([
  [
    'https://github.com/example-org/widgets',
    { owner: 'example-org', repo: 'widgets', path: 'github.com/example-org/widgets.git' },
  ],
  [
    'https://github.com/example-org/widgets.git',
    { owner: 'example-org', repo: 'widgets', path: 'github.com/example-org/widgets.git' },
  ],
  [
    'https://github.com/example-org/widgets.git.git',
    {
      owner: 'example-org',
      repo: 'widgets.git',
      path: 'github.com/example-org/widgets.git.git',
    },
  ],
  [
    'https://GitHub.com/Example-Org/Widgets.Core',
    { owner: 'example-org', repo: 'widgets.core', path: 'github.com/example-org/widgets.core.git' },
  ],
])('#parseRepoURL names the mirror of %s', (url, expected) => {
  expect(parseRepoURL(url)).toStrictEqual(expected);
});

test.each([
  ['http://github.com/example-org/widgets'],
  ['https://gitlab.com/example-org/widgets'],
  ['https://github.com/example-org'],
  ['https://github.com/example-org/widgets/tree/main'],
  ['https://github.com/example-org/widgets?x=1'],
  ['https://user@github.com/example-org/widgets'],
  ['https://github.com/example_org/widgets'],
  [`https://github.com/${'a'.repeat(40)}/widgets`],
  [`https://github.com/example-org/${'a'.repeat(101)}`],
  ['https://github.com/example-org/..'],
  ['https://github.com/example-org/.'],
  ['https://github.com/example-org/...git'],
  ['https://github.com/example-org/wid gets'],
  ['git://github.com/example-org/widgets'],
  ['https://github.com/ſtore/widgets'],
  ['https://github.com/example-org/ſidgets'],
  ['https://github.com/example-Krg/widgets'],
  ['https://github.com/example-org/widgets\n'],
])('#parseRepoURL refuses %s', (url) => {
  expect(parseRepoURL(url)).toBeNull();
});
