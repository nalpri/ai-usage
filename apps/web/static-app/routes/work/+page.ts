import { deferredThreadPageData } from '#lib/features/work/work-thread-load.ts';
import { load as currentLoad } from '../../../src/routes/work/+page.ts';
import type { PageLoad } from '../../../src/routes/work/$types';

export const load: PageLoad = (event) => currentLoad({ ...event, data: deferredThreadPageData('live') });
