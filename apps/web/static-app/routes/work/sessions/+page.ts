import { deferredWorkPageData } from '#lib/features/work/work-load.ts';
import { load as currentLoad } from '../../../../src/routes/work/sessions/+page.ts';
import type { PageLoad } from '../../../../src/routes/work/sessions/$types';

export const load: PageLoad = (event) => currentLoad({ ...event, data: deferredWorkPageData('live') });
