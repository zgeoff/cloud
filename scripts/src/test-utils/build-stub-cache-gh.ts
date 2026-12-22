import type { StubAnswer, StubHandler } from './build-stub-runner.ts';

export interface StubCacheGHScenario {
  // the answer to the list of the NixOS checks' store caches, whose stdout is what --jq prints
  readonly list: StubAnswer;

  // the answer to each delete by cache ID; an ID that is not listed here is unexpected
  readonly deletes: Readonly<Record<string, StubAnswer>>;
}

const listCommand = String.raw`gh cache list --key nixos-checks-store-main- --ref refs/heads/main --limit 100 --json id,key --jq .[] | "\(.id) \(.key)"`;

// The answers follow `gh cache list --help`, `gh cache delete --help` (gh 2.102.0, 2026-10-28) and
// `gh help exit-codes` (2026-10-12): the list prints what --jq does, and a failure exits 1.
export function buildStubCacheGH(scenario: Readonly<StubCacheGHScenario>): StubHandler {
  return (call) => {
    const command = call.argv.join(' ');

    if (command === listCommand) {
      return scenario.list;
    }

    const id = /^gh cache delete (?<id>[0-9]+)$/u.exec(command)?.groups?.['id'];

    return id === undefined ? undefined : scenario.deletes[id];
  };
}
