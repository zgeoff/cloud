import type { CustomResourceOptions, Output, Resource } from '@pulumi/pulumi';
import type { Provider } from '@pulumiverse/grafana';
import { alerting, oss } from '@pulumiverse/grafana';
import { buildDashboard } from './build-dashboard.ts';
import { buildGrafanaRuleGroups } from './build-grafana-rule-groups.ts';
import { buildNotificationArgs } from './build-notification-args.ts';
import { buildSecurityPanels } from './build-security-panels.ts';
import type { GrafanaFolder, GrafanaRule } from './types.ts';

interface GrafanaAlertingInputs {
  readonly provider: Provider;
  readonly rules: readonly GrafanaRule[];

  // the Discord webhook of the owner's backup channel, a secret
  readonly backupWebhookURL: Output<string>;

  // the chart that runs Grafana and its Prometheus datasource
  readonly grafana: Resource;
}

// The rule groups wait for the notification policy, so no rule evaluates while an older policy
// could still deliver its alert.
export function createGrafanaAlerting(inputs: GrafanaAlertingInputs): void {
  const opts = { provider: inputs.provider, dependsOn: [inputs.grafana] };

  const folderUIDs = {
    cluster: createFolder('cluster', opts).uid,
    host: createFolder('host', opts).uid,
    services: createFolder('services', opts).uid,
    security: createFolder('security', opts).uid,
    'alert-path': createFolder('alert-path', opts).uid,
  };

  const notification = buildNotificationArgs(inputs.backupWebhookURL);

  // the silent contact point keeps its first resource name, so Pulumi never replaces it
  const contactPoints = [
    new alerting.ContactPoint('alert-nowhere', notification.contactPoints.nowhere, opts),
    new alerting.ContactPoint('alert-owner-backup', notification.contactPoints.ownerBackup, opts),
  ];

  const muteTiming = new alerting.MuteTiming('alert-always-muted', notification.muteTiming, opts);

  const policy = new alerting.NotificationPolicy('alert-policy', notification.policy, {
    provider: inputs.provider,
    dependsOn: [inputs.grafana, ...contactPoints, muteTiming],
  });

  const ruleGroupOpts = { provider: inputs.provider, dependsOn: [inputs.grafana, policy] };
  const securityDashboard = buildDashboard('security', 'prometheus', buildSecurityPanels());

  for (const group of buildGrafanaRuleGroups(inputs.rules, folderUIDs)) {
    // Pulumi registers a resource in its constructor, and nothing reads a rule group's handle
    // oxlint-disable-next-line no-new
    new alerting.RuleGroup(`alert-rules-${group.folder}`, group.args, ruleGroupOpts);
  }

  // Pulumi registers a resource in its constructor, and nothing reads the dashboard's handle
  // oxlint-disable-next-line no-new
  new oss.Dashboard(
    'dashboard-security',
    { folder: folderUIDs.security, configJson: JSON.stringify(securityDashboard) },
    opts,
  );
}

function createFolder(folder: GrafanaFolder, opts: CustomResourceOptions): oss.Folder {
  return new oss.Folder(
    `alert-folder-${folder}`,
    { title: folder, uid: `geoff-cloud-${folder}` },
    opts,
  );
}
