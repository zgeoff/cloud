import { expect, test } from 'bun:test';
import { buildPlanVerdict } from './build-plan-verdict.ts';

// each reason that pulumi-kubernetes 4.35.2 gives, in provider/pkg/provider/provider.go's Configure,
// and the network errors of Go's net package that a dial can end with
test.each([
  [
    'a refused dial',
    'unable to load schema information from the API server: Get "https://127.0.0.1:1/openapi/v2?timeout=32s": dial tcp 127.0.0.1:1: connect: connection refused',
    'the Kubernetes provider could not reach https://127.0.0.1:1: dial tcp 127.0.0.1:1: connect: connection refused',
  ],
  [
    'a timed-out dial',
    'unable to load schema information from the API server: Get "https://100.69.47.33:6443/openapi/v2?timeout=32s": dial tcp 100.69.47.33:6443: i/o timeout',
    'the Kubernetes provider could not reach https://100.69.47.33:6443: dial tcp 100.69.47.33:6443: i/o timeout',
  ],
  [
    'a timed-out DNS lookup',
    'unable to load schema information from the API server: Get "https://geoffcloud:6443/openapi/v2?timeout=32s": dial tcp: lookup geoffcloud on 100.100.100.100:53: i/o timeout',
    'the Kubernetes provider could not reach https://geoffcloud:6443: dial tcp: lookup geoffcloud on 100.100.100.100:53: i/o timeout',
  ],
  [
    'a dial with no route to the host',
    'unable to load schema information from the API server: Get "https://100.69.47.33:6443/openapi/v2?timeout=32s": dial tcp 100.69.47.33:6443: connect: no route to host',
    'the Kubernetes provider could not reach https://100.69.47.33:6443: dial tcp 100.69.47.33:6443: connect: no route to host',
  ],
  [
    'a dial to an unreachable network',
    'unable to load schema information from the API server: Get "https://[fd7a:115c:a1e0::1]:6443/openapi/v2?timeout=32s": dial tcp [fd7a:115c:a1e0::1]:6443: connect: network is unreachable',
    'the Kubernetes provider could not reach https://[fd7a:115c:a1e0::1]:6443: dial tcp [fd7a:115c:a1e0::1]:6443: connect: network is unreachable',
  ],
  [
    "an API server's answer shaped like a dial error",
    'unable to load schema information from the API server: Get "https://cluster.example/openapi/v2": dial tcp fixture-secret',
    'the Kubernetes provider could not load the API server’s schema',
  ],
  [
    "the API server's answer, which can quote what it was sent",
    'unable to load schema information from the API server: the server has asked for the client to provide credentials token=fixture-secret',
    'the Kubernetes provider could not load the API server’s schema',
  ],
  [
    'a kubeconfig it cannot parse',
    'failed to parse kubeconfig data in `kubernetes:config:kubeconfig`- yaml: line 3: token=fixture-secret',
    'the Kubernetes provider could not parse its kubeconfig',
  ],
  [
    'a client configuration it cannot load',
    'unable to load Kubernetes client configuration from kubeconfig file. token=fixture-secret',
    'the Kubernetes provider could not load a client configuration from its kubeconfig',
  ],
])(
  'it prints only a safe reason for an unreachable cluster from %s',
  (_label: string, given: string, printed: string) => {
    const verdict = buildPlanVerdict({
      steps: [],
      diagnostics: [
        {
          message: `warning: configured Kubernetes cluster is unreachable: ${given}\n`,
          severity: 'warning',
        },
        { message: 'error: preview failed\n', severity: 'error' },
      ],
    });

    expect(verdict).toStrictEqual({
      exitCode: 1,
      stdout: '',
      stderr: `preview warning: ${printed}\npreview error: error: preview failed\n`,
    });
  },
);

test.each([
  ['a diagnostic without a severity', [{ message: 'error: preview failed\n' }]],
  ['a diagnostic whose message is not text', [{ message: 3, severity: 'error' }]],
  ['diagnostics that are not a list', { message: 'error: preview failed\n', severity: 'error' }],
])('it fails on a preview with %s', (_label: string, diagnostics: unknown) => {
  const verdict = buildPlanVerdict({ steps: [], diagnostics });

  expect(verdict).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'check-prod-plan: the preview holds a diagnostic without a severity or with a message that is not text\n',
  });
});

test('it holds a plan beside a diagnostic whose empty message pulumi left out', () => {
  const urn = 'urn:pulumi:prod::geoff-cloud::kubernetes:core/v1:Namespace::garden';

  const verdict = buildPlanVerdict({
    steps: [{ op: 'delete', urn }],
    diagnostics: [{ severity: 'info' }],
  });

  expect(verdict).toStrictEqual({
    exitCode: 3,
    stdout: `hold: delete of the namespace ${urn}\n`,
    stderr: '',
  });
});
