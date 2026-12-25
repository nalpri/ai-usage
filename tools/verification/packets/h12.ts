import { CURSOR_MUTATIONS } from '../faults/cursor';
import { CURSOR_EXPORT_MUTATIONS } from '../faults/cursor-exports';
import { collectionCursorExports } from '../scenarios/collection-cursor-exports';
import { collectionCursorHistories } from '../scenarios/collection-cursor-histories';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

export const h12 = definePacket(import.meta.path, [
  scenarioCheck('H12', collectionCursorExports),
  scenarioCheck('H12', collectionCursorHistories),
  detectsMutations('H12.detects-cursor-export-mutations', CURSOR_EXPORT_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H12.detects-cursor-mutations', CURSOR_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
