# Development

Set up a local checkout to work on geoff.cloud. To preview production, you need access to the
`cloud` vault and a machine that can reach the k3s API. If you change shared topology data or
maintain the Onidel provider, run the checks for that change before opening a pull request. See the
[architecture overview](../architecture/overview.md) for how cloud fits together.

## Set up a checkout

1. Install Git and the Bun version in `.bun-version`. Clone the repo and install its dependencies.

   ```bash
   git clone https://github.com/zgeoff/cloud.git
   cd cloud
   bun install
   ```

   You now have the workspace packages and the Lefthook hooks. Put `gitleaks` on your `PATH` before
   your first commit so the pre-commit hook can scan staged files.

2. For previews or provider work, install the Go version in `provider/go.mod` and the Pulumi CLI.
   Match the CLI version to the `@pulumi/pulumi` pin in `infra/package.json` to use the same SDK
   generator as CI. Verify your installed version with `pulumi version`.

## First preview

1. Ask the maintainer for read access to the 1Password vault `cloud`. Install the 1Password CLI
   (`op`) and [sign in](https://www.1password.dev/cli/app-integration/). If you use a
   [service account](https://www.1password.dev/service-accounts/use-with-1password-cli/), set
   `OP_SERVICE_ACCOUNT_TOKEN` for an account with that access. The preview resolves the secret
   references in `.env` through `op run`. Keep resolved values out of shell output and logs. See
   [Identity and credentials](../architecture/network/identity-and-credentials.md).

2. Open your checkout on `home-pc` on Tailscale, where you can reach the production k3s API. If you
   work elsewhere, arrange access to `home-pc` with the maintainer. See the
   [tailnet grants](../architecture/network/traffic.md#tailnet-ingress-and-host-ports).

3. Build the Onidel TypeScript SDK from the repo root.

   ```bash
   bun run sdk:build
   ```

   The build writes the SDK that the Pulumi program imports.

4. Preview the `prod` stack.

   ```bash
   bun run ops:preview
   ```

   Review the proposed changes in the Pulumi plan. A preview applies no changes to the stack.

5. To check for drift, run `bun run drift` from a clean checkout of `deployed/prod` on the same
   machine. Expect zero changes when production matches the deployed code. See
   [Apply by hand](./workflows.md#apply-by-hand) for the deployment baseline.

## Check the host

1. With Tailscale admin access, check over SSH whether the k3s node is ready.

   ```bash
   bun run ops:host -- 'k3s kubectl get nodes'
   ```

   Expect the node to report `Ready`.

## Change shared topology data

1. Change the value in `packages/topology/constants.json` and read it from there wherever you use
   it. Put other data shared by the host, infra and scripts in its own file in `packages/topology/`.
   Keep version pins with the tools that update them. Put the schema for data passed from infra to a
   script in `packages/topology/` so both use the same contract.
2. If the change affects an exposed route or port, update its entry in
   `packages/topology/exposure.json` and run `bun run docs:exposure`. Review the resulting
   [exposure reference](../reference/exposure.md).
3. Run `bun run check:topology`. Fix any mismatch in a config that needs a literal copy. The check
   passes when those copies and the generated exposure reference match their sources.
4. For NixOS builds and checks, use the repo root as the flake source with `path:.?dir=nixos`. The
   flake reads `packages/topology/` beside `nixos/`. Run `bun run test:nixos` to build the flake
   checks in Docker. Run it on a machine with KVM for checks that boot a VM. See
   [Host switches](../architecture/deployment/host-switches.md) for what gates a switch.

## Maintain the Onidel provider

1. Keep the current set of resources and API calls. Update dependencies or fix the overlay or
   generator config for an existing call.
2. For an API spec correction, edit `provider/spec/onidel.overlay.yaml`. For a generator change,
   edit `provider/internal/onidelapi/oapi-codegen.yaml`. Regenerate the Go client with the Go
   version in `provider/go.mod`.

   ```bash
   (cd provider && go generate ./internal/onidelapi)
   bun run provider:check
   ```

   Review the regenerated client. The provider checks verify that it matches the generator output
   and that the provider tests pass.

3. Install `jq` if needed. From the repo root, run `bun run sdk:gen` to replace the generated
   TypeScript SDK in `sdk/onidel/`. Include any changes to the generated Go client and TypeScript
   SDK in your pull request. CI runs `bun run check:sdk` against the committed SDK.
4. With Docker running, check the Nix vendor hash for the Go dependencies of the host's Onidel
   provider.

   ```bash
   bun run check:onidel-vendor
   ```

   If Nix reports a hash mismatch, update `vendorHash` in `nixos/packages/onidel-provider.nix` with
   the hash Nix computed. Rerun the check until the vendor build passes.
