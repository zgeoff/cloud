import { expect, test } from 'bun:test';
import invariant from 'tiny-invariant';
import { buildNixieProbeValues } from './build-nixie-probe-values.ts';

test("it probes nixie's readiness report every 30s for availability and degraded health", () => {
  expect(
    buildNixieProbeValues('http://nixie.nixie.svc.cluster.local:8080/health/ready'),
  ).toStrictEqual({
    podSecurityContext: { seccompProfile: { type: 'RuntimeDefault' } },
    resources: { requests: { cpu: '10m', memory: '16Mi' }, limits: { memory: '64Mi' } },
    config: {
      modules: {
        nixie_availability: {
          prober: 'http',
          timeout: '5s',
          http: {
            preferred_ip_protocol: 'ip4',
            valid_status_codes: [200],
            fail_if_body_not_matches_regexp: [String.raw`^\{"status":\s*"(ready|degraded)"\}$`],
          },
        },
        nixie_status: {
          prober: 'http',
          timeout: '5s',
          http: {
            preferred_ip_protocol: 'ip4',
            valid_status_codes: [200],
            fail_if_body_not_matches_regexp: [String.raw`^\{"status":\s*"ready"\}$`],
          },
        },
      },
    },
    serviceMonitor: {
      enabled: true,
      defaults: { module: 'nixie_availability', interval: '30s', scrapeTimeout: '10s' },
      targets: [
        {
          name: 'nixie-availability',
          url: 'http://nixie.nixie.svc.cluster.local:8080/health/ready',
        },
        {
          name: 'nixie-status',
          url: 'http://nixie.nixie.svc.cluster.local:8080/health/ready',
          module: 'nixie_status',
        },
      ],
    },
  });
});

test.each([
  ['{"status":"ready"}', true, true],
  ['{"status":"degraded"}', true, false],
  ['{"status":"unready"}', false, false],
  ['{"status":"unknown"}', false, false],
  ['{"detail":{"status":"ready"}}', false, false],
  ['', false, false],
] as const)('it checks both probe patterns against %s', (body, available, ready) => {
  const modules = buildNixieProbeValues('http://nixie.test/health/ready').config.modules;
  const [availability] = modules.nixie_availability.http.fail_if_body_not_matches_regexp;
  const [status] = modules.nixie_status.http.fail_if_body_not_matches_regexp;

  invariant(availability !== undefined && status !== undefined);

  expect([
    new RegExp(availability, 'u').test(body),
    new RegExp(status, 'u').test(body),
  ]).toStrictEqual([available, ready]);
});
