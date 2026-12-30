import { R2Bucket } from '@pulumi/cloudflare';
import type { Provider } from '@pulumi/kubernetes';
import type { Output } from '@pulumi/pulumi';
import type { ATCDaemonEndpoint } from '../inputs/index.ts';
import type { BoxxyAlertFeedGrafana } from '../shared/types.ts';
import { createClusterObservability } from './create-cluster-observability.ts';

interface ClusterObservabilityInputs {
  readonly provider: Provider;

  // the owner's backup Discord channel, which Grafana posts owner alerts and AlertUnclaimed to
  readonly backupWebhookURL: Output<string>;

  // the Viewer token that Grafana's MCP server reads Grafana with
  readonly grafanaMCPToken: Output<string>;

  // the token that boxxy's bug builds send to their Grafana MCP server, which impd's broker adds
  readonly grafanaMCPAgentsToken: Output<string>;

  readonly atcDaemons: readonly ATCDaemonEndpoint[] | undefined;

  readonly nixieReadinessURL: string | undefined;
}

interface ObservabilityInputs {
  readonly accountID: string;

  readonly cluster: ClusterObservabilityInputs | undefined;
}

interface ObservabilityOutputs {
  readonly grafanaURL?: string;
  readonly grafanaAdminPassword?: Output<string>;
  readonly alertFeedGrafana?: BoxxyAlertFeedGrafana;

  // the retired health-check Worker's bucket, which the owner names for deletion
  readonly healthCheckStateBucket: Output<string>;
}

export function createObservability(inputs: ObservabilityInputs): ObservabilityOutputs {
  // The retired health-check Worker kept its state here. Removing the bucket from code would
  // delete its data, which waits for the owner to name the bucket for deletion.
  const healthCheckState = new R2Bucket('health-check-state', {
    accountId: inputs.accountID,
    name: 'geoff-cloud-health-check-state',
    location: 'oc',
  });

  if (inputs.cluster === undefined) {
    return { healthCheckStateBucket: healthCheckState.name };
  }

  const cluster = createClusterObservability(
    inputs.cluster.provider,
    {
      backupWebhookURL: inputs.cluster.backupWebhookURL,
      grafanaMCPToken: inputs.cluster.grafanaMCPToken,
      grafanaMCPAgentsToken: inputs.cluster.grafanaMCPAgentsToken,
    },
    {
      atcDaemons: inputs.cluster.atcDaemons,
      nixieReadinessURL: inputs.cluster.nixieReadinessURL,
    },
  );

  return {
    grafanaURL: cluster.grafanaURL,
    grafanaAdminPassword: cluster.grafanaAdminPassword,
    alertFeedGrafana: cluster.alertFeedGrafana,
    healthCheckStateBucket: healthCheckState.name,
  };
}
