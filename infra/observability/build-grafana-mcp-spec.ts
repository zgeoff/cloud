import type { input } from '@pulumi/kubernetes/types';
import type { Output } from '@pulumi/pulumi';
import { exposure, topology } from '@zgeoff/cloud-topology';
import { getExposurePort } from '../shared/get-exposure-port.ts';
import { grafanaMCPTokenKey } from './build-grafana-mcp-secret-args.ts';
import { grafanaMCPImages } from './grafana-mcp-images.ts';
import { grafanaServiceURL } from './grafana-service-url.ts';

export const grafanaMCPLabels = { app: 'grafana-mcp' };

// the image's mcp-grafana user
const userID = 1000;
const groupID = 999;
const serverPort = topology.grafanaMCP.port;

// the next port up, so the two listeners differ whatever port the topology gives
const healthPort = serverPort + 1;
const relayPort = getExposurePort(exposure, 'grafana-mcp-relay');

// a client on home-pc dials the host's relay, so its Host header names the host and the relay's port
const allowedHosts = [
  `${topology.tailnet.nodes.geoffcloud.address}:${relayPort}`,
  `geoffcloud-ovh:${relayPort}`,
].join(',');

const healthCheck = { httpGet: { path: '/healthz', port: 'health' } };

export function buildGrafanaMCPSpec(tokenSecret: Output<string>): input.apps.v1.DeploymentSpec {
  return {
    replicas: 1,
    selector: { matchLabels: grafanaMCPLabels },
    template: {
      metadata: { labels: grafanaMCPLabels },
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
              `0.0.0.0:${serverPort}`,

              // the server's own port answers a probe's Host header with 403
              '--healthz-address',
              `0.0.0.0:${healthPort}`,
              '--disable-write',
              '--usage-stats=disabled',
              '--allowed-hosts',
              allowedHosts,
            ],
            env: [
              { name: 'GRAFANA_URL', value: grafanaServiceURL },
              {
                name: 'GRAFANA_SERVICE_ACCOUNT_TOKEN',
                valueFrom: { secretKeyRef: { name: tokenSecret, key: grafanaMCPTokenKey } },
              },
            ],
            ports: [
              { name: 'mcp', containerPort: serverPort },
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
