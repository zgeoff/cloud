import { buildProbeValues } from './build-probe-values.ts';
import { nixieProbeTargets } from './nixie-probe-targets.ts';

export function buildNixieProbeValues(readinessURL: string) {
  return buildProbeValues({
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
    module: 'nixie_availability',
    targets: [
      { name: nixieProbeTargets.availability, url: readinessURL },
      { name: nixieProbeTargets.status, url: readinessURL, module: 'nixie_status' },
    ],
  });
}
