import type { ResourceTransform, runtime } from '@pulumi/pulumi';
import { z } from 'zod';

// outputs holds the state a provider computes, such as a certificate's PEM, by registration key
export function buildStubResourceMocks(
  held: readonly string[] = [],
  outputs: Readonly<Record<string, Record<string, unknown>>> = {},
): {
  readonly mocks: runtime.Mocks;
  readonly registered: string[];
  readonly inputs: Map<string, Record<string, unknown>>;

  // the provider reference that each registration carried, by key
  readonly providers: Map<string, string | undefined>;

  // the mock monitor runs no transform, so a test calls each registration's transforms itself
  readonly transforms: Map<string, readonly ResourceTransform[]>;
  readonly whenRegistered: (key: string) => Promise<void>;
  readonly release: () => void;
  readonly releaseKey: (key: string) => void;
} {
  const registered: string[] = [];

  const inputs = new Map<string, Record<string, unknown>>();
  const providers = new Map<string, string | undefined>();
  const transforms = new Map<string, readonly ResourceTransform[]>();
  const started = new Map<string, PromiseWithResolvers<void>>();
  const gates = new Map(held.map((key) => [key, Promise.withResolvers<void>()]));

  // Pulumi types a registration's inputs as any
  const inputsSchema = z.record(z.string(), z.unknown());

  const getStarted = (key: string): PromiseWithResolvers<void> => {
    const existing = started.get(key) ?? Promise.withResolvers<void>();

    started.set(key, existing);

    return existing;
  };

  return {
    registered,
    inputs,
    providers,
    transforms,
    whenRegistered: (key: string) => getStarted(key).promise,
    release: () => {
      for (const gate of gates.values()) {
        gate.resolve();
      }
    },
    releaseKey: (key: string) => {
      gates.get(key)?.resolve();
    },
    mocks: {
      newResource: async (args: runtime.MockResourceArgs) => {
        const key = `${args.type}::${args.name}`;
        const state = inputsSchema.parse(args.inputs);

        registered.push(key);
        inputs.set(key, state);
        providers.set(key, args.provider);
        transforms.set(key, args.transforms ?? []);

        getStarted(key).resolve();

        await gates.get(key)?.promise;

        return { id: `${args.name}-id`, state: { ...state, ...outputs[key] } };
      },

      // a provider call is recorded and held under its token, and answers with its inputs
      call: async (args: runtime.MockCallArgs) => {
        const state = inputsSchema.parse(args.inputs);

        inputs.set(args.token, state);

        getStarted(args.token).resolve();

        await gates.get(args.token)?.promise;

        return { ...state, ...outputs[args.token] };
      },
    },
  };
}
