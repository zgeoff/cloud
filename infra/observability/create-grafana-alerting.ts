import type { CustomResourceOptions, Resource } from '@pulumi/pulumi';
import type { Provider } from '@pulumiverse/grafana';
import { alerting, oss } from '@pulumiverse/grafana';
import { buildDashboard } from './build-dashboard.ts';
import { buildGrafanaRuleGroups } from './build-grafana-rule-groups.ts';
import { buildSecurityPanels } from './build-security-panels.ts';
import { buildSilentNotificationArgs } from './build-silent-notification-args.ts';
import type { GrafanaFolder, GrafanaRule } from './types.ts';

interface GrafanaAlertingInputs {
  readonly provider: Provider;
  readonly rules: readonly GrafanaRule[];

  // the chart that runs Grafana and its Prometheus datasource
  readonly grafana: Resource;
}

interface GrafanaAlerting {
  readonly policy: alerting.NotificationPolicy;
  readonly ruleGroups: readonly alerting.RuleGroup[];
  readonly securityDashboard: oss.Dashboard;
}

// The rule groups wait for the silent policy, so no rule evaluates while an older policy could
// still deliver its alert.
export function createGrafanaAlerting(inputs: GrafanaAlertingInputs): GrafanaAlerting {
  const opts = { provider: inputs.provider, dependsOn: [inputs.grafana] };

  const folderUIDs = {
    cluster: createFolder('cluster', opts).uid,
    host: createFolder('host', opts).uid,
    services: createFolder('services', opts).uid,
    security: createFolder('security', opts).uid,
    'alert-path': createFolder('alert-path', opts).uid,
  };

  const notification = buildSilentNotificationArgs();

  const contactPoint = new alerting.ContactPoint('alert-nowhere', notification.contactPoint, opts);
  const muteTiming = new alerting.MuteTiming('alert-always-muted', notification.muteTiming, opts);

  const policy = new alerting.NotificationPolicy('alert-policy', notification.policy, {
    provider: inputs.provider,
    dependsOn: [inputs.grafana, contactPoint, muteTiming],
  });

  const securityDashboard = buildDashboard('security', 'prometheus', buildSecurityPanels());

  return {
    policy,
    ruleGroups: buildGrafanaRuleGroups(inputs.rules, folderUIDs).map(
      (group) =>
        new alerting.RuleGroup(`alert-rules-${group.folder}`, group.args, {
          provider: inputs.provider,
          dependsOn: [inputs.grafana, policy],
        }),
    ),
    securityDashboard: new oss.Dashboard(
      'dashboard-security',
      { folder: folderUIDs.security, configJson: JSON.stringify(securityDashboard) },
      opts,
    ),
  };
}

function createFolder(folder: GrafanaFolder, opts: CustomResourceOptions): oss.Folder {
  return new oss.Folder(
    `alert-folder-${folder}`,
    { title: folder, uid: `geoff-cloud-${folder}` },
    opts,
  );
}
