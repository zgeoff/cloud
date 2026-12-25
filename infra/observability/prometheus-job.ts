// The job label of Prometheus's own scrape: the chart's ServiceMonitor names the job after its
// Service, which the chart's release, named for the Chart resource, prefixes.
export const prometheusJob = 'kube-prometheus-stack-prometheus';
