import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Rejection } from '../checks';
import { concurrently } from '../concurrently';
import type { JsonValue } from '../digest';
import { AT_ONCE, type Implementation, runnerOf } from '../packets/comparisons';
import { errorCode, errorMessage, VerificationRefusal } from '../refusal';
import type { Observation } from '../replay/action';
import { compareObservations, describeDiscrepancies, rejectionsOf } from '../replay/comparison';
import { describeDifferences, isMisreading, missedCases, observationDifferences } from '../replay/judge';
import { comparedAdapter } from '../replay/native-adapter';
import type { Scenario } from '../replay/replay';
import type { ProductTree } from '../sandbox/namespace';
import { SCENARIOS } from '../scenarios/scenarios';
import { type ApprovedChange, judgeByApprovals } from '../traceability/approvals';
import { heldToByPort, withApprovedBehaviours } from '../traceability/approved-behaviours';
import { unsoundExpectations } from '../traceability/closure';
import { parityCaseOf } from '../traceability/proof';
import type { Outcome } from '../verify';
import { disputedCases } from './disputed-cases';

export interface Judgement {
  /** What was looked at. A verdict that leaves out a case the scenario states is none. */
  readonly cases: readonly string[];
  /** The first differences and the facts missed, or why there is no verdict. Nothing when the scenario passes. */
  readonly evidence?: JsonValue;
  readonly rejections: readonly Rejection[];
  readonly scenario: string;
  readonly verdict: Outcome;
}

export interface JudgeOptions {
  readonly approvals: readonly ApprovedChange[];
  /** An empty directory, where all that was observed on both sides is left for whoever looks for a cause. */
  readonly keep?: string;
  readonly temporaryDirectory: string;
}

/** What a port is compared with: the reference with every decision made in it. */
export const comparedReference = async (reference: ProductTree): Promise<Implementation> => ({
  adapter: comparedAdapter,
  tree: await withApprovedBehaviours(reference),
});

/** One clean run, or what kept it from giving an observation. */
type Seen = { readonly error: unknown } | { readonly observation: Observation };

interface Runs {
  /** Twice, side by side: what one run shows and the other does not is no behaviour to compare. */
  readonly candidate: readonly [Seen, Seen];
  readonly reference: Seen;
}

type Verdict = Omit<Judgement, 'scenario'>;

const invalid = (evidence: JsonValue): Verdict => ({ cases: [], evidence, rejections: [], verdict: 'invalid' });

const UNREADABLE = 'candidate.unreadable-answer';

/**
 * How an application can keep the harness from observing it: a store that cannot be read, a server that never listens or
 * never ends its work, a replay without an end. The reference was observed with the same means just before.
 */
const KEEPS_FROM_OBSERVING: ReadonlySet<string> = new Set([
  'harness.replay-timeout',
  'replay.probe-failed',
  'replay.store-unreadable',
]);

const describeError = (error: unknown): JsonValue => {
  if (error instanceof VerificationRefusal) {
    return { code: error.code, message: error.message };
  }
  // The message of any other error may hold a path of the host.
  return { code: 'harness.unexpected-error', errorCode: errorCode(error) ?? null };
};

/**
 * What follows from a candidate that could not be observed or compared. Its answers may be such that the scenario
 * cannot go on from them, where it goes on from those of the reference: that is its failure. Anything else says
 * nothing of it.
 */
const withoutComparison = (error: unknown): Verdict => {
  if (isMisreading(error)) {
    const evidence = { code: UNREADABLE, message: errorMessage(error) };
    return { cases: [], evidence, rejections: [{ code: UNREADABLE }], verdict: 'fail' };
  }
  return error instanceof VerificationRefusal && KEEPS_FROM_OBSERVING.has(error.code)
    ? { cases: [], evidence: describeError(error), rejections: [{ code: error.code }], verdict: 'fail' }
    : invalid(describeError(error));
};

const compare = (
  scenario: Scenario,
  reference: Observation,
  [candidate, again]: readonly [Observation, Observation],
  approvals: JudgeOptions['approvals'],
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
  const cases = [
    ...scenario.cases.map(({ id }) => id),
    ...candidate.actions.map(({ name }) => parityCaseOf(scenario.id, name)),
  ];
  const disputed = disputedCases(scenario, candidate, again);
  const isSettled = ({ caseId }: { readonly caseId: string }): boolean => !disputed.includes(caseId);
  const ofScenario = approvals.filter(({ caseId }) => caseId.startsWith(`${scenario.id}/`));
  // With every case in dispute, nothing says that the runs can be compared with anything.
  const found = cases.every((id) => disputed.includes(id)) ? [] : compareObservations(scenario, reference, candidate);
  const { open, unused } = judgeByApprovals(found.filter(isSettled), ofScenario.filter(isSettled));
  const rejections = [
    ...disputed.map((id) => ({ code: 'replay.runs-disagree', identity: id })),
    ...rejectionsOf(open),
    ...unused.map(({ id }) => ({ code: 'coverage.approval-unused', identity: id })),
  ];
  if (rejections.length === 0) {
    return { cases, rejections, verdict: 'pass' };
  }
  const evidence = {
    differences: describeDiscrepancies(open),
    ...(disputed.length === 0
      ? {}
      : { differencesOfItsRuns: describeDifferences(observationDifferences(candidate, again)) }),
    found: open.length,
    rejections: rejections.map((rejection) => ({ ...rejection })),
  };
  return { cases, evidence, rejections, verdict: 'fail' };
};

/** Whatever goes wrong in one scenario is said of that one. */
const judgeRuns = (
  scenario: Scenario,
  { candidate: [first, second], reference }: Runs,
  approvals: JudgeOptions['approvals'],
): Verdict => {
  if ('error' in reference) {
    return invalid({ ofTheReference: describeError(reference.error) });
  }
  if ('error' in first) {
    return withoutComparison(first.error);
  }
  if ('error' in second) {
    return withoutComparison(second.error);
  }
  try {
    return compare(scenario, reference.observation, [first.observation, second.observation], approvals);
  } catch (error) {
    return withoutComparison(error);
  }
};

const OWNER_ONLY_DIRECTORY = 0o700;
const OWNER_ONLY_FILE = 0o600;

/** For whoever looks for a cause, in a file of their own: what a report may not hold is in it. */
const describeFully = (error: unknown): JsonValue => ({
  detail: error instanceof VerificationRefusal ? (error.detail ?? '') : '',
  error: errorMessage(error),
});

/** Every file is new, in a directory that is new: nothing that somebody put there is written through. */
const keepRuns = async (keep: string, scenario: Scenario, { candidate, reference }: Runs): Promise<void> => {
  const directory = path.join(keep, scenario.id);
  await mkdir(directory, { mode: OWNER_ONLY_DIRECTORY });
  const [first, second] = candidate;
  for (const [name, seen] of Object.entries({ candidate: first, 'candidate-again': second, reference })) {
    const shown = 'error' in seen ? describeFully(seen.error) : seen.observation;
    await writeFile(path.join(directory, `${name}.json`), `${JSON.stringify(shown, null, 2)}\n`, {
      flag: 'wx',
      mode: OWNER_ONLY_FILE,
    });
  }
};

/** What every scenario holds a port to, those that were not asked for included: an approval may name any of them. */
const assertSound = async (scenarios: readonly Scenario[], approvals: JudgeOptions['approvals']): Promise<void> => {
  const asked = new Set(scenarios.map(({ id }) => id));
  const others = SCENARIOS.filter(({ id }) => !asked.has(id));
  const [unsound] = await unsoundExpectations({ approvals, scenarios: [...scenarios, ...others] });
  if (unsound !== undefined) {
    throw new VerificationRefusal(
      'candidate.unsound-expectations',
      `No verdict could rest on what a port is held to: ${unsound.code} ${unsound.identity}.`,
    );
  }
};

/** Judges each scenario on its own: one that cannot be judged says so and does not hide what the others found. */
export const judgeCandidate = async (
  reference: ProductTree,
  candidate: Implementation,
  scenarios: readonly Scenario[],
  { approvals, keep, temporaryDirectory }: JudgeOptions,
): Promise<Judgement[]> => {
  await assertSound(scenarios, approvals);
  const run = runnerOf({ temporaryDirectory });
  const right = await comparedReference(reference);
  const held = scenarios.map(heldToByPort);
  // The packets show that the reference repeats itself. If it did not here, that would show as a difference.
  const runs = held.flatMap((scenario) =>
    [right, candidate, candidate].map((implementation) => ({ implementation, scenario })),
  );
  const seen = await concurrently(runs, AT_ONCE, async ({ implementation, scenario }): Promise<Seen> => {
    try {
      return { observation: await run(scenario, implementation) };
    } catch (error) {
      return { error };
    }
  });
  const judgements: Judgement[] = [];
  for (const [index, scenario] of held.entries()) {
    const [ofReference, first, second] = seen.slice(3 * index, 3 * index + 3) as [Seen, Seen, Seen];
    const ofScenario: Runs = { candidate: [first, second], reference: ofReference };
    if (keep !== undefined) {
      await keepRuns(keep, scenario, ofScenario);
    }
    judgements.push({ scenario: scenario.id, ...judgeRuns(scenario, ofScenario, approvals) });
  }
  return judgements;
};

/**
 * One scenario that fails fails the candidate, whatever could not be judged beside it. A candidate passes when every
 * scenario that was asked for passes, each once and with every case it states.
 */
export const outcomeOf = (judgements: readonly Judgement[], requested: readonly Scenario[]): Outcome => {
  if (judgements.some(({ verdict }) => verdict === 'fail')) {
    return 'fail';
  }
  const isWhole = requested.map(heldToByPort).every(({ cases, id }) => {
    const [own, ...others] = judgements.filter(({ scenario }) => scenario === id);
    return others.length === 0 && own?.verdict === 'pass' && cases.every((stated) => own.cases.includes(stated.id));
  });
  return isWhole && requested.length > 0 && judgements.length === requested.length ? 'pass' : 'invalid';
};
