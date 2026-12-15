<div align="center">
  <h1>@zgeoff/pulumi-onidel</h1>
  <p><a href="https://github.com/zgeoff/cloud/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a></p>
  <p><a href="https://github.com/zgeoff/cloud/tree/main/docs">Documentation</a></p>
</div>

**@zgeoff/pulumi-onidel** is a Pulumi provider for Onidel VMs, firewall groups and firewall rules.

## Install

1. Install the Pulumi CLI, the Bun version in `.bun-version` and the Go version in `provider/go.mod`. Build the SDK and provider binary from the root of a [cloud checkout](https://github.com/zgeoff/cloud).

   ```sh
   bun install
   bun run provider:build
   bun run sdk:build
   ```

2. Install the SDK from your checkout because it has no release in the public npm registry. From your TypeScript Pulumi project, run `npm install /path/to/cloud/sdk/onidel`. Replace `/path/to/cloud` with the path to your checkout.
3. In your project's `Pulumi.yaml`, set the provider path to the directory that contains the binary in the same checkout.

   ```yaml
   plugins:
     providers:
       - name: onidel
         path: /path/to/cloud/provider/bin
   ```

## Usage

Before you preview this VM, set `osTemplateId` in your project config to a numeric Onidel OS template ID.

```typescript
import { Config } from '@pulumi/pulumi';
import { Vm } from '@zgeoff/pulumi-onidel';

const os = new Config().requireNumber('osTemplateId');
const vm = new Vm('web', { name: 'web', location: 'Melbourne', cpu: 2, ram: 2048, disk: 40, os });
```

## Features

- Import an existing VM by ID. Check the preview for replacements when you change a VM's size or image.
- Attach a firewall group to a VM and manage its rules as separate resources. See the [firewall example](https://github.com/zgeoff/cloud/tree/main/infra/edge).

## Configuration

Set `onidel:apiKey` as a Pulumi stack secret or supply `ONIDEL_API_KEY`. If you can access multiple teams with your key, set `onidel:teamId`. See the [provider configuration](https://github.com/zgeoff/cloud/blob/main/sdk/onidel/provider.ts).

## Maintain the provider

Keep the provider's resources and API calls as they are. Update dependencies or fix the overlay or generator config for an existing call. Keep raw VM responses out of logs because they can contain the root password.

1. Correct the API spec in `provider/spec/onidel.overlay.yaml` or change the generator config in `provider/internal/onidelapi/oapi-codegen.yaml`. From the repo root, run `(cd provider && go generate ./internal/onidelapi)` and `bun run provider:check`.
2. Install `jq`. Match the Pulumi CLI version to the version of `@pulumi/pulumi` pinned in `infra/package.json`. From the repo root, run `bun run sdk:gen` to replace `sdk/onidel/`. Include the generated Go client and SDK changes in your pull request. CI compares the SDK with fresh output.
3. With Docker running, run `bun run check:onidel-vendor`. If Nix reports a mismatch, set `vendorHash` in `nixos/packages/onidel-provider.nix` to the computed hash and rerun the check.

## Documentation

See the [cloud docs](https://github.com/zgeoff/cloud/tree/main/docs) and the [Pulumi deployment architecture](https://github.com/zgeoff/cloud/blob/main/docs/architecture/deployment/pulumi-applies.md).
