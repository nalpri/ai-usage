import { CHECKOUT_MUTATIONS } from '../faults/checkouts';
import { DESKTOP_MUTATIONS } from '../faults/desktop';
import { WORK_MUTATIONS } from '../faults/work';
import { WORK_COMMAND_MUTATIONS } from '../faults/work-commands';
import { collectionCheckouts, collectionCheckoutsWithoutGit } from '../scenarios/collection-checkouts';
import { collectionDesktopRegistry } from '../scenarios/collection-desktop-registry';
import { engineWorkCommands } from '../scenarios/engine-work-commands';
import { webWork } from '../scenarios/web-work';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

const SCENARIOS_OF_WORK = [
  collectionDesktopRegistry,
  collectionCheckouts,
  collectionCheckoutsWithoutGit,
  webWork,
  engineWorkCommands,
];

export const h10 = definePacket(import.meta.path, [
  ...SCENARIOS_OF_WORK.map((scenario) => scenarioCheck('H10', scenario)),
  detectsMutations('H10.detects-desktop-mutations', DESKTOP_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H10.detects-checkout-mutations', CHECKOUT_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H10.detects-work-mutations', WORK_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H10.detects-work-command-mutations', WORK_COMMAND_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
