#!/usr/bin/env bats
# bats file_tags=suite:nixie-config
# Checks deploy/nixie/config.yaml with the validation of the nixie image that the stack config pins
# as nixie.image, run locally with Docker. It touches no cluster and no cloud account.
#
# It renders the config as the nixie ConfigMap holds it (infra/cluster/create-nixie.ts), mounts it at
# nixie's default config path, and runs the image's `sandbox-manifest --needed` command with nixie's
# uid, a read-only root, no capabilities and no network. That command loads the whole config through
# the same validation that `serve` runs at start, then prints the sandbox images the config needs.
# A config that nixie accepts prints that list, and one that nixie refuses ends in its refusal.
# `health` can't stand in for it: since nixie 0.177.0 it reads only the config's `server` section.
# What this proves: the pinned nixie accepts the config's schema, profiles and roles. What it does
# not prove: the secrets and the services that `serve` reaches after the config loads.
#
# `bun run test:nixie-config` runs it; one case alone:
#
#   CASE='legacy harness' bash scripts/run-bats.sh nixie-config

# each case starts a container, which a cold host can take longer than 30 seconds over
export BATS_TEST_TIMEOUT=120

# Boot data every case needs: the nixie image the stack config pins (nixie.image), pulled once.
setup_file() {
  load '../../scripts/src/test-utils/bats/setup'
  local repo
  repo="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
  image="$(cd "$repo" && bun -e 'console.log(Bun.YAML.parse(await Bun.file("infra/Pulumi.prod.yaml").text()).config["geoff-cloud:nixie"].image)')"
  docker pull -q "$image" > /dev/null
  export image
}

setup() {
  load '../../scripts/src/test-utils/bats/setup'
  umask 022
  repo="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
  tree="$BATS_TEST_TMPDIR"
  name="nixie-config-$(basename "$BATS_RUN_TMPDIR")-$BATS_TEST_NUMBER"
}

teardown() {
  stop_timeout_watchdog
  docker rm -f "$name" > /dev/null 2>&1 || true
}

# render_config <source> <out>: the config as infra renders it into nixie's ConfigMap
render_config() {
  (cd "$repo" && SOURCE="$1" bun -e '
    import { exposure, topology } from "@zgeoff/cloud-topology";
    import { buildNixieImpConfig } from "./infra/shared/build-nixie-imp-config.ts";
    import { buildNixieSpendStopConfig } from "./infra/shared/build-nixie-spend-stop-config.ts";
    import { renderNixieConfig } from "./infra/shared/render-nixie-config.ts";
    const text = await Bun.file(process.env.SOURCE ?? "").text();
    process.stdout.write(renderNixieConfig(text, {
      imp: buildNixieImpConfig(topology),
      spendStop: buildNixieSpendStopConfig(topology, exposure),
    }));
  ') > "$2"
}

# run_load <name> <image> <config>: the image's `sandbox-manifest --needed` command, which loads the
# whole config, under the nixie container's user and security settings of the StatefulSet that
# @heynixie/pulumi-k8s registers
run_load() {
  docker run --rm --name "$1" --user 10001:10001 --read-only --security-opt no-new-privileges \
    --cap-drop ALL --network none -v "$3:/etc/nixie/config.yaml:ro" "$2" sandbox-manifest --needed
}

@test "it loads the rendered config in the pinned nixie" {
  local status=0
  render_config "$repo/deploy/nixie/config.yaml" "$tree/config.yaml"

  run_load "$name" "$image" "$tree/config.yaml" > "$tree/out" 2> "$tree/err" || status=$?
  assert_equal "$status" 0

  diff /dev/null "$tree/err"
  # the image list changes with each nixie release, so the case checks its shape: at least one
  # sandbox, each with a name and a digest-pinned nixie image
  OUT="$tree/out" bun -e '
    const needs = JSON.parse(await Bun.file(process.env.OUT ?? "").text());
    const entries = Object.values(needs);
    const isImage = (entry) =>
      typeof entry?.name === "string" &&
      /^ghcr\.io\/zgeoff\/nixie-[a-z]+@sha256:[0-9a-f]{64}$/.test(entry?.ref ?? "");
    if (entries.length === 0 || !entries.every(isImage)) {
      console.error(`not a list of sandbox images: ${JSON.stringify(needs)}`);
      process.exit(1);
    }
  '
}

@test "it refuses a legacy harness setting on a loop profile" {
  local status=0
  (cd "$repo" && bun -e '
    const config = Bun.YAML.parse(await Bun.file("deploy/nixie/config.yaml").text());
    config.models.profiles[config.models.roles.task].harness = "agent-sdk";
    console.log(Bun.YAML.stringify(config, null, 2));
  ') > "$tree/source.yaml"
  render_config "$tree/source.yaml" "$tree/config.yaml"

  run_load "$name" "$image" "$tree/config.yaml" > "$tree/out" 2> "$tree/err" || status=$?
  assert_equal "$status" 1
  diff /dev/null "$tree/err"
  sed -E 's/"time":"[^"]+",//' < "$tree/out" > "$tree/out.normal"
  diff - "$tree/out.normal" << 'EOF'
{"event":"command.failed","command":"sandbox-manifest","error":"Error","message":"nixie refuses the deployment configuration in /etc/nixie/config.yaml:\nmodels.profiles.fable-5-2-loop.harness: remove harness from the profile and set api and context_window"}
EOF
}
