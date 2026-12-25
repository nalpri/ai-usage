import { REVIEW_OUTCOME_MUTATIONS } from '../faults/review-outcomes';
import { workReviewOutcomes } from '../scenarios/work-review-outcomes';
import { workReviewRules } from '../scenarios/work-review-rules';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

export const h17 = definePacket(import.meta.path, [
  scenarioCheck('H17', workReviewOutcomes),
  scenarioCheck('H17', workReviewRules),
  detectsMutations('H17.detects-review-outcome-mutations', REVIEW_OUTCOME_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
