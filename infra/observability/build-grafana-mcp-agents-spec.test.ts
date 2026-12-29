import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { buildGrafanaMCPAgentsSpec } from './build-grafana-mcp-agents-spec.ts';

test("it runs one locked-down server that writes nothing, asks each caller for its token, answers the home server's relay alone, and refuses a wide search", () => {
  const tokenSecret = output('grafana-mcp-agents-tokens-0a1b2c3d');

  expect(buildGrafanaMCPAgentsSpec(tokenSecret)).toStrictEqual({
    replicas: 1,
    selector: { matchLabels: { app: 'grafana-mcp-agents' } },
    template: {
      metadata: { labels: { app: 'grafana-mcp-agents' } },
      spec: {
        securityContext: {
          runAsUser: 1000,
          runAsGroup: 999,
          runAsNonRoot: true,
          seccompProfile: { type: 'RuntimeDefault' },
        },
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        containers: [
          {
            name: 'mcp-grafana',
            image:
              'grafana/mcp-grafana:2.10.0@sha256:9386f8f1779b6bdbe25e50b54754348bbea39f1e37894f4e1601c18e2cef983d',
            command: ['/app/mcp-grafana'],
            args: [
              '-t',
              'streamable-http',
              '--address',
              '0.0.0.0:8000',
              '--healthz-address',
              '0.0.0.0:8001',
              '--disable-write',
              '--usage-stats=disabled',
              '--allowed-hosts',
              '10.88.0.1:18090',
              '--enabled-tools',
              'datasource,prometheus,loki,annotations',
              '--loki-guardrail-mode',
              'enforce',
              '--loki-guardrail-on-estimate-failure',
              'block',
              '--loki-guardrail-max-bytes',
              '200000000',
              '--loki-guardrail-max-range',
              '168h',
              '--prometheus-guardrail-mode',
              'enforce',
              '--datasource-max-concurrent-queries',
              '2',
            ],
            env: [
              {
                name: 'GRAFANA_URL',
                value: 'http://kube-prometheus-stack-grafana.observability.svc:80',
              },
              {
                name: 'GRAFANA_SERVICE_ACCOUNT_TOKEN',
                valueFrom: { secretKeyRef: { name: tokenSecret, key: 'viewer-token' } },
              },
              {
                name: 'MCP_GRAFANA_SERVER_TOKEN',
                valueFrom: { secretKeyRef: { name: tokenSecret, key: 'caller-token' } },
              },
            ],
            ports: [
              { name: 'mcp', containerPort: 8000 },
              { name: 'health', containerPort: 8001 },
            ],
            readinessProbe: {
              httpGet: { path: '/healthz', port: 'health' },
              periodSeconds: 10,
              failureThreshold: 3,
            },
            livenessProbe: {
              httpGet: { path: '/healthz', port: 'health' },
              periodSeconds: 30,
              failureThreshold: 3,
            },
            securityContext: {
              allowPrivilegeEscalation: false,
              readOnlyRootFilesystem: true,
              capabilities: { drop: ['ALL'] },
            },
            resources: { requests: { cpu: '10m', memory: '32Mi' }, limits: { memory: '256Mi' } },
          },
        ],
      },
    },
  });
});
