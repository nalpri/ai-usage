import { REVIEW_MUTATIONS } from '../faults/reviews';
import { workReviewAttempts } from '../scenarios/work-review-attempts';
import { workReviewInterruptions } from '../scenarios/work-review-interruptions';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

export const h15 = definePacket(import.meta.path, [
  scenarioCheck('H15', workReviewAttempts),
  scenarioCheck('H15', workReviewInterruptions),
  detectsMutations('H15.detects-review-mutations', REVIEW_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
