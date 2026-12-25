import { CHECKOUT_MUTATIONS } from '../faults/checkouts';
import { CODEX_MUTATIONS } from '../faults/codex';
import { COLLECTION_MUTATIONS } from '../faults/collection';
import { CURSOR_MUTATIONS } from '../faults/cursor';
import { CURSOR_EXPORT_MUTATIONS } from '../faults/cursor-exports';
import { DESKTOP_MUTATIONS } from '../faults/desktop';
import { FILE_TRANSFER_MUTATIONS } from '../faults/file-transfer';
import { OPENCODE_MUTATIONS } from '../faults/opencode';
import { REFUSED_STORE_MUTATIONS } from '../faults/refused-stores';
import { SESSION_MUTATIONS } from '../faults/report-sessions';
import { RTK_MUTATIONS } from '../faults/rtk';
import { SKILL_MUTATIONS } from '../faults/skills';
import { collectionCheckouts, collectionCheckoutsWithoutGit } from '../scenarios/collection-checkouts';
import { collectionClaudeHistories } from '../scenarios/collection-claude-histories';
import { collectionCodexHistories } from '../scenarios/collection-codex-histories';
import { collectionCursorExports } from '../scenarios/collection-cursor-exports';
import { collectionCursorHistories } from '../scenarios/collection-cursor-histories';
import { collectionDesktopRegistry } from '../scenarios/collection-desktop-registry';
import { collectionOpencodeHistories } from '../scenarios/collection-opencode-histories';
import { collectionRtkSavings } from '../scenarios/collection-rtk-savings';
import { collectionSkills } from '../scenarios/collection-skills';
import { reportSessionsAtScaleSmall } from '../scenarios/report-sessions-at-scale-small';
import { storeRefusedVersions } from '../scenarios/store-refused-versions';
import { webFileTransfer } from '../scenarios/web-file-transfer';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

const SCENARIOS_OF_HISTORIES = [
  collectionClaudeHistories,
  collectionCodexHistories,
  collectionOpencodeHistories,
  collectionDesktopRegistry,
  collectionCursorExports,
  collectionCursorHistories,
  collectionCheckouts,
  collectionCheckoutsWithoutGit,
  collectionRtkSavings,
  collectionSkills,
  reportSessionsAtScaleSmall,
  storeRefusedVersions,
  webFileTransfer,
];

export const h9 = definePacket(import.meta.path, [
  ...SCENARIOS_OF_HISTORIES.map((scenario) => scenarioCheck('H9', scenario)),
  detectsMutations('H9.detects-collection-mutations', COLLECTION_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-codex-mutations', CODEX_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-opencode-mutations', OPENCODE_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-desktop-mutations', DESKTOP_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-cursor-export-mutations', CURSOR_EXPORT_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-cursor-mutations', CURSOR_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-checkout-mutations', CHECKOUT_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-rtk-mutations', RTK_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-skill-mutations', SKILL_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-session-mutations', SESSION_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-refused-store-mutations', REFUSED_STORE_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H9.detects-file-transfer-mutations', FILE_TRANSFER_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
