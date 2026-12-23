import { afterAll, afterEach, beforeAll } from 'bun:test';
import { github } from './network.ts';
import { startSharedPreviewImpd, stopPreviewImpd } from './start-preview-impd.ts';

afterEach(github.reset);

// each file gets one impd that its tests share, started here so the start stays out of the first
// test's time limit, and stopped with the file
beforeAll(startSharedPreviewImpd);
afterAll(stopPreviewImpd);
