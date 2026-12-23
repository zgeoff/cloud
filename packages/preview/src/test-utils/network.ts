import { createTestNetwork } from '@zgeoff/testing/fetch';
import { createFakeGitHub } from '@zgeoff/testing/github';

export const github = createFakeGitHub();
export const network = createTestNetwork({ handlers: github.handlers });
