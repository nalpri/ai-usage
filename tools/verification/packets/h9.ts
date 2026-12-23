import { COLLECTION_MUTATIONS } from '../faults/collection';
import { SESSION_MUTATIONS } from '../faults/report-sessions';
import { collectionClaudeHistories } from '../scenarios/collection-claude-histories';
import { reportSessionsAtScaleSmall } from '../scenarios/report-sessions-at-scale-small';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

const SCENARIOS_OF_HISTORIES = [collectionClaudeHistories, reportSessionsAtScaleSmall];

export const h9 = definePacket(import.meta.path, [
  ...SCENARIOS_OF_HISTORIES.map((scenario) => scenarioCheck('H9', scenario)),
  detectsMutations('H9.detects-collection-mutations', COLLECTION_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-session-mutations', SESSION_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
