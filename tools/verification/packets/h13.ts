import { WORK_MUTATIONS } from '../faults/work';
import { WORK_PULL_REQUEST_MUTATIONS } from '../faults/work-pull-requests';
import { webWork } from '../scenarios/web-work';
import { workPullRequests } from '../scenarios/work-pull-requests';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

export const h13 = definePacket(import.meta.path, [
  scenarioCheck('H13', webWork),
  scenarioCheck('H13', workPullRequests),
  detectsMutations('H13.detects-work-mutations', WORK_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H13.detects-work-pull-request-mutations', WORK_PULL_REQUEST_MUTATIONS, {
    isLeftOutOfFastRun: true,
  }),
]);
