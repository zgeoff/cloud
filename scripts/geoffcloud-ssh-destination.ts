import { topology } from '@zgeoff/cloud-topology';

// Where the operator scripts reach the host over ssh. The address keeps working when the host's
// name changes.
export const geoffcloudSSHDestination = `root@${topology.tailnet.nodes.geoffcloud.address}`;
