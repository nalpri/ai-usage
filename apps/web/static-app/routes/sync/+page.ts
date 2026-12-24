import { deferredSyncPageData } from '#lib/features/sync/sync-load.ts';
import { load as currentLoad } from '../../../src/routes/sync/+page.ts';
import type { PageLoad } from '../../../src/routes/sync/$types';

export const load: PageLoad = (event) => currentLoad({ ...event, data: deferredSyncPageData() });
