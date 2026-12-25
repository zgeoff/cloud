import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { buildMockTunnelRoute } from '../src/test-utils/build-mock-tunnel-route.ts';
import { buildTunnelIngresses } from './build-tunnel-ingresses.ts';

test("it sends the atc gateway's hostname to its service, with the 404 catch-all last", () => {
  const service = output('http://atc-gateway.atc.svc.cluster.local:8414');

  expect(
    buildTunnelIngresses([buildMockTunnelRoute({ hostname: 'atc.geoff.cloud', service })]),
  ).toStrictEqual([{ hostname: 'atc.geoff.cloud', service }, { service: 'http_status:404' }]);
});

test('it keeps each route in order and limits a route with a path to that path', () => {
  const service = output('http://atc-gateway.atc.svc.cluster.local:8414');

  expect(
    buildTunnelIngresses([
      buildMockTunnelRoute({ hostname: 'atc.geoff.cloud', service }),
      buildMockTunnelRoute({
        hostname: 'pepys-webhook.geoff.cloud',
        service: 'http://pepys-ingest.pepys.svc.cluster.local:8080',
        path: '^(?:/webhook/github)$',
      }),
    ]),
  ).toStrictEqual([
    { hostname: 'atc.geoff.cloud', service },
    {
      hostname: 'pepys-webhook.geoff.cloud',
      path: '^(?:/webhook/github)$',
      service: 'http://pepys-ingest.pepys.svc.cluster.local:8080',
    },
    { service: 'http_status:404' },
  ]);
});

test('it refuses a hostname that the exposure registry lists for the tailnet only', () => {
  expect(() =>
    buildTunnelIngresses([buildMockTunnelRoute({ hostname: 'pepys-api.geoff.cloud' })]),
  ).toThrowWithMessage(
    Error,
    'tunnel hostname pepys-api.geoff.cloud is a tailnet-hostname entry in packages/topology/exposure.json; a route needs a public tunnel-hostname entry',
  );
});

test('it refuses a hostname that the exposure registry does not list', () => {
  expect(() =>
    buildTunnelIngresses([buildMockTunnelRoute({ hostname: 'grafana.geoff.cloud' })]),
  ).toThrowWithMessage(
    Error,
    'tunnel hostname grafana.geoff.cloud is not in packages/topology/exposure.json; a route needs a public tunnel-hostname entry',
  );
});

test('it holds only the 404 catch-all without a route', () => {
  expect(buildTunnelIngresses([])).toStrictEqual([{ service: 'http_status:404' }]);
});

test('it makes cloudflared require the Access token on a route that names an Access application', () => {
  const service = output('http://atc-gateway.atc.svc.cluster.local:8414');
  const teamName = output('example-team');
  const audience = output('0123456789abcdef');

  expect(
    buildTunnelIngresses([
      buildMockTunnelRoute({
        hostname: 'atc.geoff.cloud',
        service,
        path: '^/login$',
        access: { teamName, audience },
      }),
    ]),
  ).toStrictEqual([
    {
      hostname: 'atc.geoff.cloud',
      path: '^/login$',
      service,
      originRequest: { access: { required: true, teamName, audTags: [audience] } },
    },
    { service: 'http_status:404' },
  ]);
});
