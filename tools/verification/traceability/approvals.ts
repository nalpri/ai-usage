import path from 'node:path';
import { Schema } from 'effect';
import { readRecordFile } from '../decode';
import { canonicalJson } from '../digest';
import type { Discrepancy } from '../replay/comparison';

export const APPROVALS_PATH = path.join(import.meta.dir, 'approved-changes.json');

/** A decision nobody can look up, or that gives no reason, is none. */
const Written = Schema.String.check(Schema.isPattern(/\S/));

/**
 * One difference from the reference that was decided. It covers the value named and no other, at one place of one case,
 * so it holds the implementation to the new value from then on. A fact a scenario states cannot be approved away.
 */
const ApprovedChange = Schema.Struct({
  caseId: Schema.String,
  /** Where it was decided: a decision record or a pull request. */
  decision: Written,
  /** What the reference does. Absent when it has nothing at that place. */
  expected: Schema.optionalKey(Schema.Json),
  id: Written,
  /** What replaces it. Absent when nothing does. */
  observed: Schema.optionalKey(Schema.Json),
  path: Schema.String,
  rationale: Written,
  reason: Schema.Literals(['parity.calls', 'parity.files', 'parity.left-running', 'parity.result', 'parity.stored']),
  /** The case of the same scenario that holds the implementation to what must not change along with it. */
  regressionCase: Schema.String,
});

const ApprovedChanges = Schema.Struct({ changes: Schema.Array(ApprovedChange), version: Schema.Literal(1) });

export type ApprovedChange = typeof ApprovedChange.Type;

export const loadApprovals = async (filePath: string = APPROVALS_PATH): Promise<readonly ApprovedChange[]> =>
  (await readRecordFile(ApprovedChanges, filePath, 'coverage.invalid-approvals', 'The approved changes')).changes;

const isApprovedBy = (discrepancy: Discrepancy, change: ApprovedChange): boolean => {
  const [found, decided] = [discrepancy, change].map(({ caseId, expected, observed, path: at, reason }) => ({
    caseId,
    expected,
    observed,
    path: at,
    reason,
  }));
  return canonicalJson(found) === canonicalJson(decided);
};

/** Every difference that nobody decided, and every decision that no longer describes a difference. */
export const judgeByApprovals = (
  found: readonly Discrepancy[],
  approvals: readonly ApprovedChange[],
): { readonly open: readonly Discrepancy[]; readonly unused: readonly ApprovedChange[] } => ({
  open: found.filter((discrepancy) => !approvals.some((change) => isApprovedBy(discrepancy, change))),
  unused: approvals.filter((change) => !found.some((discrepancy) => isApprovedBy(discrepancy, change))),
});
