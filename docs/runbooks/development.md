# Development

Set up a local checkout to work on geoff.cloud. To preview production, you need access to the
`cloud` vault and a machine that can reach the k3s API. If you change shared topology data or
maintain the Onidel provider, run the checks for that change before opening a pull request. See the
[architecture overview](../architecture/overview.md) for how cloud fits together.

## Set up a checkout

1. Install Git and the version of Bun in `.bun-version`. Clone the repo and install its dependencies.

   ```bash
   git clone https://github.com/zgeoff/cloud.git
   cd cloud
   bun install
   ```

   Put `gitleaks` on your `PATH` before your first commit so Lefthook can scan staged files.

2. For previews or provider work, install the Go version in `provider/go.mod` and the Pulumi CLI.
   Match the CLI version to the `@pulumi/pulumi` pin in `infra/package.json` to use the same SDK
   generator as CI.

## First preview

1. Ask the maintainer for read access to the 1Password vault `cloud`. Install the 1Password CLI
   (`op`) and [sign in](https://www.1password.dev/cli/app-integration/). If you use a
   [service account](https://www.1password.dev/service-accounts/use-with-1password-cli/), set
   `OP_SERVICE_ACCOUNT_TOKEN` to the token for an account with read access to the vault. See
   [Identity and credentials](../architecture/network/identity-and-credentials.md).

2. Use a checkout on `home-pc`, where you can reach the production k3s API over Tailscale. If you
   work elsewhere, arrange access to `home-pc` with the maintainer. See the
   [tailnet grants](../architecture/network/traffic.md#tailnet-ingress-and-host-ports).

3. Build the Onidel TypeScript SDK from the repo root.

   ```bash
   bun run sdk:build
   ```

4. Preview the `prod` stack.

   ```bash
   bun run ops:preview
   ```

   Review the proposed changes in the Pulumi plan.

5. To check for drift, follow the first step under [Answer drift](./drift-check.md#answer-drift).

## Check the host

1. With Tailscale admin access, check over SSH whether the k3s node is ready.

   ```bash
   bun run ops:host -- 'k3s kubectl get nodes'
   ```

   Expect the node to report `Ready`.

## Change shared topology data

Follow the [topology package instructions](../../packages/topology/README.md#change-shared-topology-data)
to update shared settings, regenerate the exposure reference and run the checks.

## Maintain the Onidel provider

Use the Go version in `provider/go.mod` and follow the
[provider maintenance steps](../../provider/README.md#maintain-the-provider).
