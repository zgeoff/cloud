import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { buildGrafanaMCPSpec } from './build-grafana-mcp-spec.ts';

test("it runs one locked-down server with its write tools off, which answers the relay's two host names, reads the token from the Secret and serves its health check on a port of its own", () => {
  const tokenSecret = output('grafana-mcp-token-0a1b2c3d');

  expect(buildGrafanaMCPSpec(tokenSecret)).toStrictEqual({
    replicas: 1,
    selector: { matchLabels: { app: 'grafana-mcp' } },
    template: {
      metadata: { labels: { app: 'grafana-mcp' } },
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
              '100.69.47.33:18089,geoffcloud-ovh:18089',
            ],
            env: [
              {
                name: 'GRAFANA_URL',
                value: 'http://kube-prometheus-stack-grafana.observability.svc:80',
              },
              {
                name: 'GRAFANA_SERVICE_ACCOUNT_TOKEN',
                valueFrom: { secretKeyRef: { name: tokenSecret, key: 'token' } },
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
