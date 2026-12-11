**@zgeoff/pulumi-onidel** is a Pulumi provider for Onidel VMs and firewalls. Get the provider only
from a cloud checkout.
Run `bun run provider:build` and `bun run sdk:build` from the cloud checkout. Install the SDK
from `sdk/onidel` and point your project at the binary in `provider/bin`, as in
[the cloud project](../infra/Pulumi.yaml). Set `onidel:apiKey` as a Pulumi stack secret.

Before you preview this VM, set `osTemplateId` in your project config to a numeric Onidel OS template ID.

```typescript
import { Config } from '@pulumi/pulumi';
import { Vm } from '@zgeoff/pulumi-onidel';

const os = new Config().requireNumber('osTemplateId');
const vm = new Vm('web', { name: 'web', location: 'Melbourne', cpu: 2, ram: 2048, disk: 40, os });
```

See [production applies](../docs/architecture/deployment/pulumi-applies.md) and
[provider maintenance](../docs/runbooks/development.md#maintain-the-onidel-provider).
