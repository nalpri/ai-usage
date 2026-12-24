import { deferredDelegationPageData } from '#lib/features/delegation/delegation-load.ts';
import { load as currentLoad } from '../../../src/routes/delegation/+page.ts';
import type { PageLoad } from '../../../src/routes/delegation/$types';

export const load: PageLoad = (event) => currentLoad({ ...event, data: deferredDelegationPageData(event.url) });
