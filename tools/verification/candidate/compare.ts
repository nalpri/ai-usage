import type { Rejection } from '../checks';
import type { JsonValue } from '../digest';
import type { Observation } from '../replay/action';
import { compareObservations, type Discrepancy, describeDiscrepancies, rejectionsOf } from '../replay/comparison';
import { describeDifferences, missedCases, observationDifferences } from '../replay/judge';
import type { Scenario } from '../replay/replay';
import { type ApprovedChange, judgeByApprovals } from '../traceability/approvals';
import { parityCaseOf } from '../traceability/proof';
import type { Outcome } from '../verify';
import { disputedCases } from './disputed-cases';

export interface Verdict {
  /** What was looked at. A verdict that leaves out a case the scenario states is none. */
  readonly cases: readonly string[];
  /** The first differences and the facts missed, or why there is no verdict. Nothing when the scenario passes. */
  readonly evidence?: JsonValue;
  readonly rejections: readonly Rejection[];
  readonly verdict: Outcome;
}

export const invalid = (evidence: JsonValue): Verdict => ({ cases: [], evidence, rejections: [], verdict: 'invalid' });

/** What either run does otherwise than the reference, each difference once. */
const foundInEither = (
  scenario: Scenario,
  reference: Observation,
  runs: readonly [Observation, Observation],
): Discrepancy[] => {
  const found = runs.flatMap((run) => compareObservations(scenario, reference, run));
  const named = new Map<string, Discrepancy>();
  for (const discrepancy of found) {
    const { caseId, path, reason } = discrepancy;
    const name = JSON.stringify([caseId, reason, path]);
    named.set(name, named.get(name) ?? discrepancy);
  }
  return [...named.values()];
};

/**
 * What two runs of a candidate say of it beside one of the reference. A case that the two answer differently is no
 * behaviour to compare, and is rejected as that. In every other case both are held to the reference: what the harness
 * calls a random identifier depends on all that came before it, so that one run may differ where the other does not
 * though both read alike.
 */
export const compareRuns = (
  scenario: Scenario,
  reference: Observation,
  runs: readonly [Observation, Observation],
  approvals: readonly ApprovedChange[],
): Verdict => {
  const unfounded = missedCases(scenario, reference);
  if (unfounded.length > 0) {
    // A fact that is untrue of what a port must be is no reason to reject the port.
    const missed = unfounded.map(({ differences, id }) => ({
      caseId: id,
      differences: describeDifferences(differences),
    }));
    return invalid({ code: 'candidate.unfounded-case', missed });
  }
  const performed = new Set(runs.flatMap(({ actions }) => actions.map(({ name }) => name)));
  const cases = [
    ...scenario.cases.map(({ id }) => id),
    ...[...performed].map((name) => parityCaseOf(scenario.id, name)),
  ];
  const disputed = disputedCases(scenario, ...runs);
  const isSettled = ({ caseId }: { readonly caseId: string }): boolean => !disputed.includes(caseId);
  const ofScenario = approvals.filter(({ caseId }) => caseId.startsWith(`${scenario.id}/`));
  // With every case in dispute, nothing says that the runs can be compared with anything.
  const found = cases.every((id) => disputed.includes(id)) ? [] : foundInEither(scenario, reference, runs);
  const { open, unused } = judgeByApprovals(found.filter(isSettled), ofScenario.filter(isSettled));
  // A busy machine makes the log of one run or another slow. One that is slow in every run of the candidate, and not
  // beside it in the reference, may lose every record, and nothing else would tell.
  const isLogSlow = reference.slowLogs.length === 0 && runs.every(({ slowLogs }) => slowLogs.length > 0);
  const rejections = [
    ...disputed.map((id) => ({ code: 'replay.runs-disagree', identity: id })),
    ...rejectionsOf(open),
    ...unused.map(({ id }) => ({ code: 'coverage.approval-unused', identity: id })),
    ...(isLogSlow ? [{ code: 'candidate.slow-log', identity: scenario.id }] : []),
  ];
  if (rejections.length === 0) {
    return { cases, rejections, verdict: 'pass' };
  }
  const evidence = {
    differences: describeDiscrepancies(open),
    ...(disputed.length === 0 ? {} : { differencesOfItsRuns: describeDifferences(observationDifferences(...runs)) }),
    found: open.length,
    rejections: rejections.map((rejection) => ({ ...rejection })),
    ...(isLogSlow ? { slowLogs: runs.map(({ slowLogs }) => [...slowLogs]) } : {}),
  };
  return { cases, evidence, rejections, verdict: 'fail' };
};
