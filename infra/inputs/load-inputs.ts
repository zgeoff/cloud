import { loadClusterInputs } from './load-cluster-inputs.ts';
import { loadImpdInputs } from './load-impd-inputs.ts';
import { requireCloudflareAccountID } from './require-cloudflare-account-id.ts';
import type { Environment, HomeImpdInputs, StackConfig } from './types.ts';

type ClusterInputs = NonNullable<ReturnType<typeof loadClusterInputs>>;

interface Inputs {
  readonly accountID: string;

  readonly hostOnTailnet: boolean;

  readonly cluster?: ClusterInputs;

  readonly impd?: HomeImpdInputs;
}

export function loadInputs(config: StackConfig, env: Environment): Inputs {
  const cluster = loadClusterInputs(config, env);

  return {
    accountID: requireCloudflareAccountID(env),
    hostOnTailnet: config.getBoolean('hostOnTailnet') ?? false,
    ...loadImpdInputs(config, env),
    ...(cluster === undefined ? {} : { cluster }),
  };
}
