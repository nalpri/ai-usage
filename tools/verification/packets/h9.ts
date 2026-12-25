import { CODEX_MUTATIONS } from '../faults/codex';
import { COLLECTION_MUTATIONS } from '../faults/collection';
import { CURSOR_MUTATIONS } from '../faults/cursor';
import { CURSOR_EXPORT_MUTATIONS } from '../faults/cursor-exports';
import { OPENCODE_MUTATIONS } from '../faults/opencode';
import { collectionClaudeHistories } from '../scenarios/collection-claude-histories';
import { collectionCodexHistories } from '../scenarios/collection-codex-histories';
import { collectionCursorExports } from '../scenarios/collection-cursor-exports';
import { collectionCursorHistories } from '../scenarios/collection-cursor-histories';
import { collectionOpencodeHistories } from '../scenarios/collection-opencode-histories';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

const SCENARIOS_OF_HISTORIES = [
  collectionClaudeHistories,
  collectionCodexHistories,
  collectionOpencodeHistories,
  collectionCursorExports,
  collectionCursorHistories,
];

export const h9 = definePacket(import.meta.path, [
  ...SCENARIOS_OF_HISTORIES.map((scenario) => scenarioCheck('H9', scenario)),
  detectsMutations('H9.detects-collection-mutations', COLLECTION_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-codex-mutations', CODEX_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-opencode-mutations', OPENCODE_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-cursor-export-mutations', CURSOR_EXPORT_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-cursor-mutations', CURSOR_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
