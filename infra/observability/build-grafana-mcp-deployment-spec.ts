import type { input } from '@pulumi/kubernetes/types';
import { grafanaMCPImages } from './grafana-mcp-images.ts';
import { grafanaServiceURL } from './grafana-service-url.ts';

interface GrafanaMCPServer {
  readonly labels: Readonly<Record<string, string>>;
  readonly port: number;

  // each Host header the server answers, as host:port
  readonly allowedHosts: readonly string[];

  // the flags this server has beside those that every Grafana MCP server here runs with
  readonly args: readonly string[];

  // the variables that hold its tokens, each read from a Secret
  readonly tokens: readonly input.core.v1.EnvVar[];
}

// the image's mcp-grafana user
const userID = 1000;
const groupID = 999;
const healthCheck = { httpGet: { path: '/healthz', port: 'health' } };

// One locked-down pod of Grafana's MCP server with its write tools off.
export function buildGrafanaMCPDeploymentSpec(
  server: GrafanaMCPServer,
): input.apps.v1.DeploymentSpec {
  // the next port up, so the two listeners differ whatever port the topology gives
  const healthPort = server.port + 1;

  return {
    replicas: 1,
    selector: { matchLabels: server.labels },
    template: {
      metadata: { labels: server.labels },
      spec: {
        securityContext: {
          runAsUser: userID,
          runAsGroup: groupID,
          runAsNonRoot: true,
          seccompProfile: { type: 'RuntimeDefault' },
        },
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        containers: [
          {
            name: 'mcp-grafana',
            image: grafanaMCPImages.serverImage,

            // the image's entrypoint sets a transport and an address of its own
            command: ['/app/mcp-grafana'],
            args: [
              '-t',
              'streamable-http',
              '--address',
              `0.0.0.0:${server.port}`,

              // the server's own port answers a probe's Host header with 403
              '--healthz-address',
              `0.0.0.0:${healthPort}`,
              '--disable-write',
              '--usage-stats=disabled',
              '--allowed-hosts',
              server.allowedHosts.join(','),
              ...server.args,
            ],
            env: [{ name: 'GRAFANA_URL', value: grafanaServiceURL }, ...server.tokens],
            ports: [
              { name: 'mcp', containerPort: server.port },
              { name: 'health', containerPort: healthPort },
            ],
            readinessProbe: { ...healthCheck, periodSeconds: 10, failureThreshold: 3 },
            livenessProbe: { ...healthCheck, periodSeconds: 30, failureThreshold: 3 },
            securityContext: {
              allowPrivilegeEscalation: false,
              readOnlyRootFilesystem: true,
              capabilities: { drop: ['ALL'] },
            },

            // the server idles near 20Mi, and holds each query's result while it answers
            resources: { requests: { cpu: '10m', memory: '32Mi' }, limits: { memory: '256Mi' } },
          },
        ],
      },
    },
  };
}
