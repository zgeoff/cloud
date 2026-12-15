// Vendored because 1.13.0 is not on Grafana's OCI registry and the GitHub release download fails
// on CI runners. Moving to OCI means upgrading to a version that is there. The path is relative to
// the Pulumi project folder (infra/), which keeps the stored input the same in every checkout.
export const alloyChart = {
  chart: './observability/charts/alloy-1.13.0.tgz',
};
