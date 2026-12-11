**@zgeoff/cloud-topology** exports the shared settings and network exposure registry for
the cloud workspace.

Read a shared setting from your TypeScript code in the workspace.

```ts
import { topology } from '@zgeoff/cloud-topology';

const apiPort = topology.k3s.apiPort;
```

See [network traffic](../../docs/architecture/network/traffic.md) and
[how to change shared topology](../../docs/runbooks/development.md#change-shared-topology).
