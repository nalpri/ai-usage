import type { LocalTimeCell } from '@ai-usage/report-core/session-query';
import { getContext, type Snippet, setContext } from 'svelte';
import type { DashboardDateRangeSearch } from '../../foundation/dashboard/dashboard-search';

/** A destination owns its controls and URL writes. The shell just gives them a place to render. */
export interface AnalysisToolbar {
  readonly activityRevision: string | undefined;
  readonly canInspect: boolean;
  readonly canZoomOut: boolean;
  readonly controls: Snippet;
  readonly selectHour: (cell: LocalTimeCell) => void;
  readonly selectRange: (range: DashboardDateRangeSearch) => void;
  readonly timeZone: string;
  readonly zoomOut: (all: boolean) => void;
}

type Register = (toolbar: AnalysisToolbar) => () => void;
const key = Symbol('analysis-toolbar');
export const provideAnalysisToolbar = (register: Register): void => {
  setContext(key, register);
};
export const useAnalysisToolbar = (): Register | undefined => getContext(key);
