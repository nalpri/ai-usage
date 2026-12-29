import { SKILL_CHANGE_MUTATIONS } from '../faults/skill-changes';
import { webSkillChanges } from '../scenarios/web-skill-changes';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

export const h16 = definePacket(import.meta.path, [
  scenarioCheck('H16', webSkillChanges),
  detectsMutations('H16.detects-skill-change-mutations', SKILL_CHANGE_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
