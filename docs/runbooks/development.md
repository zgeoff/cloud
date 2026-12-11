# Set up a contributor checkout

Use the Bun version in [`.bun-version`](../../.bun-version) and install Git and gitleaks for
the commit hook. Run `bun install` from your checkout. For a production preview, install Go
at the version in [`provider/go.mod`](../../provider/go.mod) and the Pulumi CLI at the
`@pulumi/pulumi` version in [`infra/package.json`](../../infra/package.json). Install the
1Password CLI and follow [Preview a change](./prod-apply.md#preview-a-change-before-merging) for
vault and network access.

## Maintain the Onidel provider

1. Edit the [API overlay](../../provider/spec/onidel.overlay.yaml) or
   [generator config](../../provider/internal/onidelapi/oapi-codegen.yaml). Run
   `(cd provider && go generate ./internal/onidelapi)` and `bun run provider:check`.
2. Install `jq`. Regenerate the SDK with `bun run sdk:gen` and the pinned Pulumi CLI. Include
   the generated Go client and SDK in your PR.
3. With Docker running, run `bun run check:onidel-vendor`. If Nix reports a mismatch, update
   `vendorHash` in [the Nix package](../../nixos/packages/onidel-provider.nix) and recheck.

## Change shared topology

1. Edit `constants.json` or `exposure.json` in `packages/topology/` and keep shared values there.
   After changing the exposure registry, run `bun run docs:exposure` and review
   [the generated table](../reference/exposure.md). Run `bun run check:topology`.
2. Use `path:.?dir=nixos` from the repo root so the Nix flake can read the shared JSON.
   Run `bun run test:nixos` with Docker. Use a host with KVM for checks that boot a VM.
