import { createTestNetwork } from '@zgeoff/testing/fetch';

// each test adds the services it calls
export const network = createTestNetwork({ handlers: [] });
