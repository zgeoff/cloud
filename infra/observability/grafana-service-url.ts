import { observabilityNamespace } from './observability-namespace.ts';

// the Service that kube-prometheus-stack names after its release, on the Grafana chart's port 80
export const grafanaServiceURL = `http://kube-prometheus-stack-grafana.${observabilityNamespace}.svc:80`;
