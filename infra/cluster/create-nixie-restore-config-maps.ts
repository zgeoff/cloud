import type { Provider } from '@pulumi/kubernetes';
import type { StatefulSet } from '@pulumi/kubernetes/apps/v1';
import { ConfigMap } from '@pulumi/kubernetes/core/v1';
import type { Output } from '@pulumi/pulumi';
import { nixieConfigKey } from './constants.ts';
import { readNixieRestoreScripts } from './read-nixie-restore-scripts.ts';

interface NixieRestoreConfigMapInputs {
  readonly namespace: Output<string>;
  readonly statefulSet: StatefulSet;

  // the rendered config of the running nixie, which the restore Job's `nixie restore` reads
  readonly config: string;
}

// The backup CronJob mounts neither ConfigMap: only the restore Job, whose YAML names them, reads
// them.
export function createNixieRestoreConfigMaps(
  cluster: Provider,
  inputs: NixieRestoreConfigMapInputs,
): void {
  createScriptConfigMap(cluster, inputs.namespace);
  createConfigMap(cluster, inputs);
}

function createScriptConfigMap(cluster: Provider, namespace: Output<string>): ConfigMap {
  return new ConfigMap(
    'nixie-backup-script',
    {
      // a fixed name, because the restore Job's YAML names it
      metadata: { name: 'nixie-backup-script', namespace },
      data: readNixieRestoreScripts(),
    },

    // Pulumi replaces a ConfigMap whose data changes, and a create under the same name fails while
    // the old one exists
    { provider: cluster, deleteBeforeReplace: true },
  );
}

function createConfigMap(cluster: Provider, inputs: NixieRestoreConfigMapInputs): ConfigMap {
  return new ConfigMap(
    'nixie-backup-config',
    {
      // a fixed name, as on the script, because the restore Job's YAML names it
      metadata: { name: 'nixie-backup-config', namespace: inputs.namespace },
      data: { [nixieConfigKey]: inputs.config },
    },

    // as on the script: each change to config.yaml replaces it; after nixie rolls, so a failed
    // rollout leaves the restore with the config the running nixie accepts
    { provider: cluster, deleteBeforeReplace: true, dependsOn: [inputs.statefulSet] },
  );
}
