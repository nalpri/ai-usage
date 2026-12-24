import type { WebQueryHydrationState } from '#lib/query/client.ts';
import type { LayoutLoad } from '../../src/routes/$types';

export const ssr = false;
export const trailingSlash = 'never';

const emptyQueryState: WebQueryHydrationState = { dehydratedState: { mutations: [], queries: [] } };

/** What the server load answers to a navigation: nothing is known yet, and each part of the shell asks for its own. */
export const load: LayoutLoad = () => ({
  activityRangeQueryState: emptyQueryState,
  quotaQueryState: emptyQueryState,
  runtimeMode: 'live' as const,
});
