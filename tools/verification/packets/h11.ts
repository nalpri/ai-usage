import { FILE_TRANSFER_MUTATIONS } from '../faults/file-transfer';
import { REFUSED_STORE_MUTATIONS } from '../faults/refused-stores';
import { SESSION_MUTATIONS } from '../faults/report-sessions';
import { RTK_MUTATIONS } from '../faults/rtk';
import { SKILL_MUTATIONS } from '../faults/skills';
import { collectionRtkSavings } from '../scenarios/collection-rtk-savings';
import { collectionSkills } from '../scenarios/collection-skills';
import { reportSessionsAtScaleSmall } from '../scenarios/report-sessions-at-scale-small';
import { storeRefusedVersions } from '../scenarios/store-refused-versions';
import { webFileTransfer } from '../scenarios/web-file-transfer';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

const SCENARIOS_OF_SESSIONS = [
  collectionRtkSavings,
  collectionSkills,
  reportSessionsAtScaleSmall,
  storeRefusedVersions,
  webFileTransfer,
];

export const h11 = definePacket(import.meta.path, [
  ...SCENARIOS_OF_SESSIONS.map((scenario) => scenarioCheck('H11', scenario)),
  detectsMutations('H11.detects-rtk-mutations', RTK_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H11.detects-skill-mutations', SKILL_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H11.detects-session-mutations', SESSION_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H11.detects-refused-store-mutations', REFUSED_STORE_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H11.detects-file-transfer-mutations', FILE_TRANSFER_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
