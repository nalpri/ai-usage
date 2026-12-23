import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { concurrently } from '../concurrently';
import type { JsonValue } from '../digest';
import { AT_ONCE, type Implementation, runnerOf } from '../packets/comparisons';
import { errorMessage, VerificationRefusal } from '../refusal';
import type { Observation } from '../replay/action';
import { compareObservations, describeDiscrepancies, rejectionsOf } from '../replay/comparison';
import { describeDifferences, missedCases } from '../replay/judge';
import { comparedAdapter } from '../replay/native-adapter';
import type { Scenario } from '../replay/replay';
import type { ProductTree } from '../sandbox/namespace';
import { type ApprovedChange, judgeByApprovals } from '../traceability/approvals';
import { withApprovedBehaviours } from '../traceability/approved-behaviours';
import type { Outcome } from '../verify';

export interface Judgement {
  /** The first differences and the facts missed, or why there is no verdict. Nothing when the scenario passes. */
  readonly evidence?: JsonValue;
  readonly scenario: string;
  readonly verdict: Outcome;
}

export interface JudgeOptions {
  readonly approvals: readonly ApprovedChange[];
  /** Where the whole of what was observed on both sides is left for whoever looks for a cause. */
  readonly keep?: string;
  readonly temporaryDirectory: string;
}

/** The scenario with the facts that only a port is held to among its own. */
export const heldToByPort = (scenario: Scenario): Scenario => ({
  ...scenario,
  cases: [...scenario.cases, ...(scenario.portCases ?? [])],
});

/** What a port is compared with: the reference with every decision made in it. */
export const comparedReference = async (reference: ProductTree): Promise<Implementation> => ({
  adapter: comparedAdapter,
  tree: await withApprovedBehaviours(reference),
});

interface Observed {
  readonly candidate: Observation;
  readonly reference: Observation;
}

const judgeScenario = (
  scenario: Scenario,
  { candidate, reference }: Observed,
  approvals: JudgeOptions['approvals'],
) => {
  const unfounded = missedCases(scenario, reference);
  if (unfounded.length > 0) {
    // A fact that is untrue of what a port must be is no reason to reject the port.
    const missed = unfounded.map(({ differences, id }) => ({
      caseId: id,
      differences: describeDifferences(differences),
    }));
    return { evidence: { code: 'candidate.unfounded-case', missed }, verdict: 'invalid' as const };
  }
  const ofScenario = approvals.filter(({ caseId }) => caseId.startsWith(`${scenario.id}/`));
  const { open, unused } = judgeByApprovals(compareObservations(scenario, reference, candidate), ofScenario);
  if (open.length === 0 && unused.length === 0) {
    return { verdict: 'pass' as const };
  }
  const evidence = {
    differences: describeDiscrepancies(open),
    found: open.length,
    rejections: rejectionsOf(open).map((rejection) => ({ ...rejection })),
    unusedApprovals: unused.map(({ id }) => id),
  };
  return { evidence, verdict: 'fail' as const };
};

/** Judges each scenario on its own: one that cannot be judged says so and does not hide what the others found. */
export const judgeCandidate = async (
  reference: ProductTree,
  candidate: Implementation,
  scenarios: readonly Scenario[],
  { approvals, keep, temporaryDirectory }: JudgeOptions,
): Promise<Judgement[]> => {
  const run = runnerOf({ temporaryDirectory });
  const compared = await comparedReference(reference);
  const held = scenarios.map(heldToByPort);
  const runs = held.flatMap((scenario) =>
    [compared, candidate].map((implementation) => ({ implementation, scenario })),
  );
  const observed = await concurrently(runs, AT_ONCE, async ({ implementation, scenario }) => {
    try {
      return await run(scenario, implementation);
    } catch (error) {
      if (error instanceof VerificationRefusal) {
        return error;
      }
      throw error;
    }
  });
  return await Promise.all(
    held.map(async (scenario, index): Promise<Judgement> => {
      const [reference_, candidate_] = observed.slice(2 * index, 2 * index + 2);
      const sides = { candidate: candidate_, reference: reference_ };
      const refusal = [reference_, candidate_].find((side) => side instanceof VerificationRefusal);
      if (keep !== undefined) {
        const directory = path.join(keep, scenario.id);
        await mkdir(directory, { recursive: true });
        for (const [side, content] of Object.entries(sides)) {
          const shown =
            content instanceof VerificationRefusal ? { code: content.code, message: content.message } : content;
          await writeFile(path.join(directory, `${side}.json`), `${JSON.stringify(shown, null, 2)}\n`);
        }
      }
      return refusal instanceof VerificationRefusal
        ? {
            evidence: { code: refusal.code, message: errorMessage(refusal) },
            scenario: scenario.id,
            verdict: 'invalid',
          }
        : { scenario: scenario.id, ...judgeScenario(scenario, sides as Observed, approvals) };
    }),
  );
};

/** One scenario that fails fails the candidate, whatever could not be judged beside it. */
export const outcomeOf = (judgements: readonly Judgement[]): Outcome => {
  const verdicts = new Set(judgements.map(({ verdict }) => verdict));
  if (verdicts.has('fail')) {
    return 'fail';
  }
  return verdicts.has('invalid') || verdicts.size === 0 ? 'invalid' : 'pass';
};
