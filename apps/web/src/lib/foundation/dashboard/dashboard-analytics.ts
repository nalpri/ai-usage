import type { LineMeasurementAccumulator } from '@ai-usage/report-core/analytics';

export interface ProjectGroup extends LineMeasurementAccumulator {
  cache: number;
  cost: number;
  fresh: number;
  key: string;
  label: string;
  priced: number;
  sessions: number;
  tools: number;
  turns: number;
}
