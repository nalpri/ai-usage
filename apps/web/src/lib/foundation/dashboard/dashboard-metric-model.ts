export type DashboardMetricKind =
  | 'actual-cost'
  | 'api-value'
  | 'fresh-tokens'
  | 'mean-cost'
  | 'rtk-savings'
  | 'sessions'
  | 'subscription-value'
  | 'tool-calls'
  | 'turns';

export interface MetricDelta {
  hint: string;
  pct: number;
}

export interface Metric {
  delta?: MetricDelta | null;
  hint?: string;
  kind: DashboardMetricKind;
  label: string;
  value: string;
}
