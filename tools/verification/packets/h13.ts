import { WORK_MUTATIONS } from '../faults/work';
import { webWork } from '../scenarios/web-work';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

export const h13 = definePacket(import.meta.path, [
  scenarioCheck('H13', webWork),
  detectsMutations('H13.detects-work-mutations', WORK_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
