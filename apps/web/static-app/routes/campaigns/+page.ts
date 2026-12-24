import { deferredCampaignsPageData } from '#lib/features/campaigns/campaigns-load.ts';
import { load as currentLoad } from '../../../src/routes/campaigns/+page.ts';
import type { PageLoad } from '../../../src/routes/campaigns/$types';

export const load: PageLoad = (event) => currentLoad({ ...event, data: deferredCampaignsPageData('live') });
