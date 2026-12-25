import { CHECKOUT_MUTATIONS } from '../faults/checkouts';
import { DESKTOP_MUTATIONS } from '../faults/desktop';
import { collectionCheckouts, collectionCheckoutsWithoutGit } from '../scenarios/collection-checkouts';
import { collectionDesktopRegistry } from '../scenarios/collection-desktop-registry';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

const SCENARIOS_OF_WORK = [collectionDesktopRegistry, collectionCheckouts, collectionCheckoutsWithoutGit];

export const h10 = definePacket(import.meta.path, [
  ...SCENARIOS_OF_WORK.map((scenario) => scenarioCheck('H10', scenario)),
  detectsMutations('H10.detects-desktop-mutations', DESKTOP_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H10.detects-checkout-mutations', CHECKOUT_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
