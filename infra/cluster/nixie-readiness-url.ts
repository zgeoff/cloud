import { nixieAPIPort } from '@heynixie/pulumi-k8s';

export const nixieReadinessURL = `http://nixie.nixie.svc.cluster.local:${String(nixieAPIPort)}/health/ready`;
