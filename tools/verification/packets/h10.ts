import { CHECKOUT_MUTATIONS } from '../faults/checkouts';
import { DESKTOP_MUTATIONS } from '../faults/desktop';
import { PULL_REQUEST_MUTATIONS } from '../faults/pull-requests';
import { WORK_MUTATIONS } from '../faults/work';
import { WORK_PULL_REQUEST_MUTATIONS } from '../faults/work-pull-requests';
import { collectionCheckouts, collectionCheckoutsWithoutGit } from '../scenarios/collection-checkouts';
import { collectionDesktopRegistry } from '../scenarios/collection-desktop-registry';
import {
  collectionPullRequests,
  collectionPullRequestsTooSlow,
  collectionPullRequestsWithoutGh,
} from '../scenarios/collection-pull-requests';
import { collectionPullRequestsRefused } from '../scenarios/collection-pull-requests-refused';
import { webWork } from '../scenarios/web-work';
import { workPullRequests } from '../scenarios/work-pull-requests';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

const SCENARIOS_OF_WORK = [
  collectionDesktopRegistry,
  collectionCheckouts,
  collectionCheckoutsWithoutGit,
  collectionPullRequests,
  collectionPullRequestsRefused,
  collectionPullRequestsTooSlow,
  collectionPullRequestsWithoutGh,
  webWork,
  workPullRequests,
];

export const h10 = definePacket(import.meta.path, [
  ...SCENARIOS_OF_WORK.map((scenario) => scenarioCheck('H10', scenario)),
  detectsMutations('H10.detects-desktop-mutations', DESKTOP_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H10.detects-checkout-mutations', CHECKOUT_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H10.detects-pull-request-mutations', PULL_REQUEST_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H10.detects-work-mutations', WORK_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H10.detects-work-pull-request-mutations', WORK_PULL_REQUEST_MUTATIONS, {
    isLeftOutOfFastRun: true,
  }),
]);
