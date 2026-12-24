import { load as currentLoad } from '../../../../src/routes/skills/matrix/+page.ts';
import type { PageLoad } from '../../../../src/routes/skills/matrix/$types';

export const load: PageLoad = (event) => currentLoad(event);
