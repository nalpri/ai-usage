import { prefetchNavigationIntent } from '#lib/features/shell/intent-prefetch.ts';
import { prefetchWorkJournalRoute } from '#lib/features/work/journal/work-journal-load.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ data }) => {
  await prefetchNavigationIntent(data.queryState, prefetchWorkJournalRoute);
  return data;
};
