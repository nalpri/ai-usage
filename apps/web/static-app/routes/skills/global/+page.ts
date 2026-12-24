import { load as currentLoad } from '../../../../src/routes/skills/global/+page.ts';
import type { PageLoad } from '../../../../src/routes/skills/global/$types';

export const load: PageLoad = (event) => currentLoad(event);
