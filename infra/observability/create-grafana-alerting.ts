import type { CustomResourceOptions, Output, Resource } from '@pulumi/pulumi';
import type { Provider } from '@pulumiverse/grafana';
import { alerting, oss } from '@pulumiverse/grafana';
import { buildDashboard } from './build-dashboard.ts';
import type { GrafanaRuleGroup } from './build-grafana-rule-groups.ts';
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

// The rule groups wait for the silent policy, so no rule evaluates while an older policy could
// still deliver its alert.
export function createGrafanaAlerting(inputs: GrafanaAlertingInputs): void {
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

  for (const group of buildGrafanaRuleGroups(inputs.rules, folderUIDs)) {
    createRuleGroup(group, { provider: inputs.provider, dependsOn: [inputs.grafana, policy] });
  }

  createSecurityDashboard(folderUIDs.security, opts);
}

function createFolder(folder: GrafanaFolder, opts: CustomResourceOptions): oss.Folder {
  return new oss.Folder(
    `alert-folder-${folder}`,
    { title: folder, uid: `geoff-cloud-${folder}` },
    opts,
  );
}

function createRuleGroup(group: GrafanaRuleGroup, opts: CustomResourceOptions): alerting.RuleGroup {
  return new alerting.RuleGroup(`alert-rules-${group.folder}`, group.args, opts);
}

function createSecurityDashboard(
  folderUID: Output<string>,
  opts: CustomResourceOptions,
): oss.Dashboard {
  const dashboard = buildDashboard('security', 'prometheus', buildSecurityPanels());

  return new oss.Dashboard(
    'dashboard-security',
    { folder: folderUID, configJson: JSON.stringify(dashboard) },
    opts,
  );
}
