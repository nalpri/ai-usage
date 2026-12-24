import { deferredSkillsShellRoute } from '#lib/features/skills/shell/data.ts';
import { load as currentLoad } from '../../../src/routes/skills/+layout.ts';
import type { LayoutLoad } from '../../../src/routes/skills/$types';

export const load: LayoutLoad = (event) => {
  const { queryState, source } = deferredSkillsShellRoute();
  return currentLoad({ ...event, data: { queryState, source } });
};
