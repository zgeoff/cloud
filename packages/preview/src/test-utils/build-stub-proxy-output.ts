import type { SpendProxyIO } from '../../build-spend-proxy-io.ts';

export interface StubProxyOutput {
  readonly io: SpendProxyIO;

  // fails the next read of every proxy's output with this error; the proxies run on
  readonly breakOutput: (error: Error) => void;
}

// Runs each proxy for real and passes its own output on, until the test breaks that output, as a
// broken pipe would.
export function buildStubProxyOutput(io: SpendProxyIO): StubProxyOutput {
  const outputs: TransformStreamDefaultController<Uint8Array>[] = [];

  return {
    io: {
      ...io,
      runProxy: (argv) => {
        const child = io.runProxy(argv);

        const passing = new TransformStream<Uint8Array, Uint8Array>({
          start: (controller) => {
            outputs.push(controller);
          },
        });

        // the proxy's own pipe stays open, so the proxy can still write to it
        const stdout = child.stdout.pipeThrough(passing, { preventCancel: true });

        return Object.defineProperty(child, 'stdout', { value: stdout });
      },
    },
    breakOutput: (error) => {
      for (const output of outputs) {
        output.error(error);
      }
    },
  };
}
