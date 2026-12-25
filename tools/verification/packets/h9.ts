import { CODEX_MUTATIONS } from '../faults/codex';
import { CODEX_QUOTA_MUTATIONS } from '../faults/codex-quotas';
import { COLLECTION_MUTATIONS } from '../faults/collection';
import { OPENCODE_MUTATIONS } from '../faults/opencode';
import { collectionClaudeHistories } from '../scenarios/collection-claude-histories';
import { collectionCodexHistories } from '../scenarios/collection-codex-histories';
import { collectionCodexQuotas } from '../scenarios/collection-codex-quotas';
import { collectionOpencodeHistories } from '../scenarios/collection-opencode-histories';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

const SCENARIOS_OF_HISTORIES = [
  collectionClaudeHistories,
  collectionCodexHistories,
  collectionOpencodeHistories,
  collectionCodexQuotas,
];

export const h9 = definePacket(import.meta.path, [
  ...SCENARIOS_OF_HISTORIES.map((scenario) => scenarioCheck('H9', scenario)),
  detectsMutations('H9.detects-collection-mutations', COLLECTION_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-codex-mutations', CODEX_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-opencode-mutations', OPENCODE_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-codex-quota-mutations', CODEX_QUOTA_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
