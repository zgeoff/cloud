import { afterEach } from 'bun:test';
import { githubReads, installationTokens } from './constants.ts';

afterEach(() => {
  installationTokens.length = 0;
  githubReads.length = 0;
});
