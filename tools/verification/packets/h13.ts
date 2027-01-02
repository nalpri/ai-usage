import { WEB_WORK_COMMAND_MUTATIONS } from '../faults/web-work-commands';
import { WORK_MUTATIONS } from '../faults/work';
import { WORK_COMMAND_MUTATIONS } from '../faults/work-commands';
import { WORK_PULL_REQUEST_MUTATIONS } from '../faults/work-pull-requests';
import { engineWorkCommands } from '../scenarios/engine-work-commands';
import { webWork } from '../scenarios/web-work';
import { webWorkCommands } from '../scenarios/web-work-commands';
import { workPullRequestWaits } from '../scenarios/work-pull-request-waits';
import { workPullRequests } from '../scenarios/work-pull-requests';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

export const h13 = definePacket(import.meta.path, [
  ...[webWork, engineWorkCommands, webWorkCommands, workPullRequests, workPullRequestWaits].map((scenario) =>
    scenarioCheck('H13', scenario),
  ),
  detectsMutations('H13.detects-work-mutations', WORK_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H13.detects-work-command-mutations', [...WORK_COMMAND_MUTATIONS, ...WEB_WORK_COMMAND_MUTATIONS], {
    isLeftOutOfFastRun: true,
  }),
  detectsMutations('H13.detects-work-pull-request-mutations', WORK_PULL_REQUEST_MUTATIONS, {
    isLeftOutOfFastRun: true,
  }),
]);
