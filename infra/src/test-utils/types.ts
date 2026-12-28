// a promtool case of one Grafana rule: the series it reads, a time to evaluate it at, and the alerts
// it raises then, with only the annotations that render the query's value
export interface GrafanaRuleCase {
  readonly rule: string;
  readonly outcome: 'fires' | 'clears';
  readonly behaviour: string;
  readonly interval?: string;

  // Grafana's cadence unless set; a longer one reaches a day-scale threshold within the test's time
  readonly evaluationInterval?: string;
  readonly series: readonly { readonly series: string; readonly values: string }[];
  readonly evalTime: string;
  readonly alerts: readonly {
    readonly labels: Readonly<Record<string, string>>;
    readonly annotations: Readonly<Record<string, string>>;
  }[];
}
