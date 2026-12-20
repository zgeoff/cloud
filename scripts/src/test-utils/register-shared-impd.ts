import { startTestImpd } from '@impz/testing';
import { startSharedScriptsImpdPerFile } from './start-scripts-impd.ts';

// each file gets one impd that its tests share, started here so the start stays out of the first
// test's time limit, and stopped with the file; the package loads with the preload, outside the
// start hook's time limit
startSharedScriptsImpdPerFile(startTestImpd);
