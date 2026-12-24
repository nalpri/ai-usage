import { load as currentLoad } from '../../../../../src/routes/skills/projects/[projectKey]/+page.ts';
import type { PageLoad } from '../../../../../src/routes/skills/projects/[projectKey]/$types';

export const load: PageLoad = (event) => currentLoad(event);
