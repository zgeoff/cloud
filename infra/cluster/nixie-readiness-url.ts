import { NIXIE_PORT } from '@heynixie/pulumi-k8s';

export const nixieReadinessURL = `http://nixie.nixie.svc.cluster.local:${String(NIXIE_PORT)}/health/ready`;
