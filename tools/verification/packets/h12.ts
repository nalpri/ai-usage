import { CURSOR_MUTATIONS } from '../faults/cursor';
import { CURSOR_EXPORT_MUTATIONS } from '../faults/cursor-exports';
import { SKILL_CHANGE_MUTATIONS } from '../faults/skill-changes';
import { collectionCursorExports } from '../scenarios/collection-cursor-exports';
import { collectionCursorHistories } from '../scenarios/collection-cursor-histories';
import { webSkillChanges } from '../scenarios/web-skill-changes';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

export const h12 = definePacket(import.meta.path, [
  scenarioCheck('H12', collectionCursorExports),
  scenarioCheck('H12', collectionCursorHistories),
  scenarioCheck('H12', webSkillChanges),
  detectsMutations('H12.detects-cursor-export-mutations', CURSOR_EXPORT_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H12.detects-cursor-mutations', CURSOR_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H12.detects-skill-change-mutations', SKILL_CHANGE_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
