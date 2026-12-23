import path from 'node:path';
import { Schema } from 'effect';
import { readRecordFile } from '../decode';

export const APPROVALS_PATH = path.join(import.meta.dir, 'approved-changes.json');

/**
 * One difference from the reference that was decided. It covers the value named and no other, at one place of one case.
 * A fact a scenario states cannot be approved away: the scenario is then wrong, and changes.
 */
const ApprovedChange = Schema.Struct({
  caseId: Schema.String,
  /** Where it was decided: a decision record or a pull request. */
  decision: Schema.String,
  /** What the reference does. Absent when it has nothing at that place. */
  expected: Schema.optionalKey(Schema.Json),
  id: Schema.String,
  /** What replaces it. Absent when nothing does. */
  observed: Schema.optionalKey(Schema.Json),
  path: Schema.String,
  rationale: Schema.String,
  reason: Schema.Literals(['parity.calls', 'parity.files', 'parity.left-running', 'parity.result', 'parity.stored']),
  /** The case that holds the implementation to the new behaviour. */
  regressionCase: Schema.String,
});

const ApprovedChanges = Schema.Struct({ changes: Schema.Array(ApprovedChange), version: Schema.Literal(1) });

export type ApprovedChange = typeof ApprovedChange.Type;

export const loadApprovals = async (filePath: string = APPROVALS_PATH): Promise<readonly ApprovedChange[]> =>
  (await readRecordFile(ApprovedChanges, filePath, 'coverage.invalid-approvals', 'The approved changes')).changes;
