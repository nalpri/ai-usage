import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { judgeCandidate, outcomeOf } from './candidate/judge';
import { makeKept, requestedOf } from './candidate/request';
import { openLikeReference } from './candidate/tree';
import { withheldIfPrivate } from './checks';
import { rejectionsExpectedOf } from './faults/mutation';
import { MUTATIONS } from './faults/mutations';
import { BASELINE_PATH, emptyBaseline, loadBaseline, rejectBaseline } from './measure/baseline';
import { measureWorkload, withWorkload, writeBaseline } from './measure/campaign';
import { judgeMeasured, type MeasuredWorkload, measureCandidate, workloadsForCandidate } from './measure/candidate';
import { judgeBaseline, loadBudgets } from './measure/judge';
import { endure } from './measure/small-machine';
import { WORKLOADS } from './measure/workloads';
import { compareWithReference, faulty } from './packets/comparisons';
import { PACKETS } from './packets/registry';
import { protectFrom } from './protection';
import { collectInventory } from './reference/inventory';
import {
  assertInventoryRegistered,
  loadRegisteredInventory,
  REGISTERED_INVENTORY_PATH,
} from './reference/inventory-check';
import { materializeReference, verificationCacheRoot } from './reference/materialize';
import { loadReferencePin } from './reference/pin';
import { materializeWebReference } from './reference/web-build';
import { errorMessage, VerificationRefusal } from './refusal';
import type { CheckResult } from './register/records';
import { deriveStatuses, loadRegister } from './register/register';
import { referenceAdapter } from './replay/adapter';
import { describeDiscrepancies, rejectionsOf } from './replay/comparison';
import { loadApprovals } from './traceability/approvals';
import { UNHELD_DECISIONS } from './traceability/approved-behaviours';
import { identifyPackets, type Outcome, type VerifierLocation, verifyPackets } from './verify';

const REPOSITORY = path.resolve(import.meta.dir, '../..');
const LOCATION: VerifierLocation = {
  packets: PACKETS,
  register: path.join(import.meta.dir, 'register'),
  repository: REPOSITORY,
  verifier: import.meta.dir,
};

const USAGE = `Usage: bun run verification <operation>

  reference             materialize the pinned reference in the cache, or verify the copy already there
  inventory [--write]   compare the reference with the registered inventory; --write records it for review
  candidate <directory> [<scenario>...] [--keep <directory>]
                        judge a candidate made of native programs by the scenarios named, every one by default;
                        --keep leaves all that was observed on both sides in a new directory outside the repository
  control [<fault>]     show how one deliberate fault is rejected, or list the faults; fails when it is, as a port would
  endure <minutes>      leave the reference alone at its own cadence and hold its quota polls to it
  guard <commit>        from a checkout of the reviewed revision, refuse a commit that changes the product and what
                        the product is held to
  measure [<workload>]  run the performance workloads on the reference, one by one, and record its numbers
  measure --candidate <directory> [<workload>...]
                        run those that ask only the engine on a candidate and hold its numbers to the budgets;
                        nothing is recorded
  status                state of every packet, derived from its receipts and the current inputs
  verify [H<n>...]      run packets in dependency order, every one by default, and go on where a run was interrupted;
                        --record files the receipts, --fast leaves out what takes long or depends on real time,
                        --part runs the packets named and not what they rest on, which another run has to do
`;

/** Zero means every requirement of the invoked scope passed. A refusal is not a product failure. */
const EXIT_CODES: Readonly<Record<Outcome, number>> = { fail: 1, invalid: 2, pass: 0 };

const VERIFY_OPTIONS: ReadonlySet<string> = new Set(['--fast', '--part', '--record']);

const print = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
};

const report = (line: string, isPrivate = false): void => {
  if (!isPrivate || process.stderr.isTTY) {
    process.stderr.write(`${line}\n`);
  }
};

const withTemporaryDirectory = async <Value>(operate: (directory: string) => Promise<Value>): Promise<Value> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-verification-'));
  try {
    return await operate(directory);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

const runReference = async (): Promise<Outcome> => {
  const pin = await loadReferencePin();
  await materializeReference(pin, { repository: REPOSITORY });
  print({
    bun: pin.toolchain.bun,
    commit: pin.commit,
    dependencySha256: pin.dependencySha256,
    sourceSha256: pin.sourceSha256,
    tree: pin.tree,
    verdict: 'pass',
  });
  return 'pass';
};

const runInventory = async (write: boolean): Promise<Outcome> => {
  const pin = await loadReferencePin();
  const tree = await materializeReference(pin, { repository: REPOSITORY });
  const observed = await withTemporaryDirectory((directory) => collectInventory(tree, pin.commit, directory));
  if (write) {
    await writeFile(REGISTERED_INVENTORY_PATH, `${JSON.stringify(observed, null, 2)}\n`);
  } else {
    assertInventoryRegistered(await loadRegisteredInventory(), observed);
  }
  const counts = Object.fromEntries(Object.entries(observed.surfaces).map(([surface, { count }]) => [surface, count]));
  print({ commit: observed.commit, counts, sha256: observed.sha256, verdict: write ? 'recorded' : 'pass' });
  return 'pass';
};

const runStatus = async (): Promise<Outcome> => {
  const pin = await loadReferencePin();
  const register = await loadRegister(LOCATION.register);
  const statuses = deriveStatuses(register, await identifyPackets(LOCATION, register, pin));
  const next = statuses.find(({ state }) => state !== 'passed');
  print({ next: next?.id ?? null, packets: statuses, reference: pin.commit });
  return statuses.every(({ state }) => state === 'passed') ? 'pass' : 'invalid';
};

const reportCheck = ({ durationMs, evidence, id, reason, verdict }: CheckResult): void => {
  report(`${verdict.padEnd(7)} ${id} (${reason}, ${durationMs} ms)`);
  if (verdict !== 'pass' && evidence !== undefined) {
    report(JSON.stringify(evidence, null, 2));
  }
};

const runVerify = async (options: readonly string[]): Promise<Outcome> => {
  const pin = await loadReferencePin();
  const record = options.includes('--record');
  const { outcome, ...summary } = await verifyPackets(LOCATION, pin, {
    isFast: options.includes('--fast'),
    isPart: options.includes('--part'),
    onCheck: reportCheck,
    onDiagnostic: report,
    onRejected: ({ code, identity }) => report(`not resumed (${[code, identity].filter(Boolean).join(', ')})`),
    record,
    requested: options.filter((option) => !VERIFY_OPTIONS.has(option)),
  });
  print({ ...summary, recorded: record, reference: pin.commit, verdict: outcome });
  return outcome;
};

/** Minutes of work on a machine that should do nothing else. What was measured is written after each workload. */
const runMeasure = async (requested: readonly string[]): Promise<Outcome> => {
  const unknown = requested.find((id) => !WORKLOADS.some((workload) => workload.id === id));
  if (unknown !== undefined) {
    throw new VerificationRefusal('measure.unknown-workload', `There is no workload ${unknown}.`);
  }
  const pin = await loadReferencePin();
  const tree = await materializeWebReference(pin, { repository: REPOSITORY });
  const ground = await emptyBaseline(pin);
  for (const workload of WORKLOADS.filter(({ id }) => requested.length === 0 || requested.includes(id))) {
    const measured = await withTemporaryDirectory((temporaryDirectory) =>
      measureWorkload(workload, { onRun: report, subject: { adapter: referenceAdapter, tree }, temporaryDirectory }),
    );
    // One that cannot be read is not overwritten: what it holds took half an hour.
    const previous = existsSync(BASELINE_PATH) ? await loadBaseline() : undefined;
    await writeBaseline(withWorkload(previous, ground, workload, measured));
  }
  const judgements = judgeBaseline(await loadBudgets(), await loadBaseline());
  print({ judgements, reference: pin.commit, verdict: 'recorded' });
  return 'pass';
};

/** The same work on a candidate. Its numbers are held to the budgets and stand beside those of the reference. */
const runCandidateMeasure = async ([directory, ...requested]: readonly string[]): Promise<Outcome> => {
  if (directory === undefined || directory.startsWith('--')) {
    throw new VerificationRefusal(
      'candidate.invalid-options',
      'Give the directory of the candidate after --candidate.',
    );
  }
  const workloads = workloadsForCandidate(requested);
  const pin = await loadReferencePin();
  const baseline = await loadBaseline();
  const [stale] = await rejectBaseline(baseline, pin);
  if (stale !== undefined) {
    throw new VerificationRefusal(stale.code, `The numbers of the reference cannot be used: ${stale.identity}.`);
  }
  const tree = await materializeWebReference(pin, { repository: REPOSITORY });
  return await withTemporaryDirectory(async (temporaryDirectory) => {
    const { commit, implementation, sha256 } = await openLikeReference(directory, tree, temporaryDirectory);
    const reference = { adapter: referenceAdapter, tree };
    const measured: Record<string, MeasuredWorkload> = {};
    for (const workload of workloads) {
      measured[workload.id] = await measureCandidate(
        workload,
        { candidate: implementation, reference },
        temporaryDirectory,
      );
      report(`${workload.id}: measured`);
    }
    const budgets = await loadBudgets();
    const { besideReference, judgements } = judgeMeasured(budgets, baseline, measured);
    const isOver = budgets.status === 'frozen' && judgements.some(({ verdict }) => verdict === 'exceeded');
    const isUndecided = judgements.some(({ verdict }) => verdict === 'incomplete');
    const whole = isUndecided ? 'invalid' : 'pass';
    const outcome = isOver || besideReference.length > 0 ? 'fail' : whole;
    print({
      besideReference,
      budgets: budgets.status,
      candidate: { commit, sha256 },
      judgements,
      measured,
      reference: pin.commit,
      verdict: outcome,
    });
    return outcome;
  });
};

/** A fault put into the reference and judged like a port, so that anybody can see what a rejection looks like. */
const runControl = async (id: string | undefined): Promise<Outcome> => {
  if (id === undefined) {
    print({ controls: MUTATIONS.map(({ id: fault, scenario }) => ({ id: fault, scenario: scenario.id })) });
    return 'pass';
  }
  const mutation = MUTATIONS.find((candidate) => candidate.id === id);
  if (mutation === undefined) {
    throw new VerificationRefusal('control.unknown-fault', `There is no deliberate fault ${id}.`);
  }
  const tree = await materializeWebReference(await loadReferencePin(), { repository: REPOSITORY });
  const [discrepancies = []] = await withTemporaryDirectory(async (temporaryDirectory) =>
    compareWithReference({ replays: 2, temporaryDirectory }, tree, await faulty(tree, [mutation])),
  );
  const outcome = discrepancies.length === 0 ? 'pass' : 'fail';
  print({
    control: id,
    expected: rejectionsExpectedOf(mutation),
    observed: rejectionsOf(discrepancies),
    differences: describeDiscrepancies(discrepancies),
    verdict: outcome,
  });
  return outcome;
};

/** Seconds per scenario. Nothing of the candidate runs outside a sandbox. */
const runCandidate = async (options: readonly string[]): Promise<Outcome> => {
  const { directory, keep, scenarios } = await requestedOf(options, REPOSITORY);
  const pin = await loadReferencePin();
  const tree = await materializeWebReference(pin, { repository: REPOSITORY });
  const approvals = await loadApprovals();
  return await withTemporaryDirectory(async (temporaryDirectory) => {
    const candidate = await openLikeReference(directory, tree, temporaryDirectory);
    if (keep !== undefined) {
      await makeKept(keep, verificationCacheRoot());
    }
    const judgements = await judgeCandidate(tree, candidate.implementation, scenarios, {
      approvals,
      temporaryDirectory,
      ...(keep === undefined ? {} : { keep }),
    });
    const outcome = outcomeOf(judgements, scenarios);
    print({
      candidate: { commit: candidate.commit, interpreted: candidate.interpreted, sha256: candidate.sha256 },
      notJudged: { absent: candidate.absent, decisions: UNHELD_DECISIONS },
      reference: pin.commit,
      // The rejections are in the evidence, beside what they reject.
      scenarios: judgements.map(({ rejections: _, ...judgement }) => withheldIfPrivate(judgement, report)),
      verdict: outcome,
    });
    return outcome;
  });
};

const runGuard = async (candidate: string): Promise<Outcome> => {
  const { protectedCommit, verdict } = await protectFrom(REPOSITORY, candidate);
  const outcome = 'code' in verdict ? 'fail' : 'pass';
  print({ candidate, protected: protectedCommit, ...verdict, verdict: outcome });
  return outcome;
};

const HIGHEST_MINUTES = 24 * 60;

const runEndurance = async (option: string): Promise<Outcome> => {
  const minutes = Number(option);
  if (!(Number.isInteger(minutes) && minutes > 0 && minutes <= HIGHEST_MINUTES)) {
    throw new VerificationRefusal(
      'measure.invalid-duration',
      'An endurance run lasts a whole number of minutes, up to a day.',
    );
  }
  const pin = await loadReferencePin();
  const tree = await materializeWebReference(pin, { repository: REPOSITORY });
  const { readings, rejections, schedule } = await withTemporaryDirectory((directory) =>
    endure({ adapter: referenceAdapter, tree }, path.join(directory, 'run'), minutes),
  );
  const [start, ...minuteReadings] = readings;
  const resident = minuteReadings.map(({ counters }) => counters.residentBytes ?? Number.NaN);
  const publications = minuteReadings.reduce((total, { counters }) => total + (counters.publications ?? Number.NaN), 0);
  const missing = [...new Set(readings.flatMap((reading) => reading.missing))];
  const kept = rejections.length > 0 ? 'fail' : 'pass';
  const outcome = missing.length > 0 ? 'invalid' : kept;
  print({
    minutes,
    missing,
    publications,
    reference: pin.commit,
    rejections,
    residentBytes: { first: resident[0], highest: Math.max(...resident), last: resident.at(-1) },
    schedule,
    start: start?.counters,
    verdict: outcome,
  });
  return outcome;
};

/** Undefined when the options are not those of the operation. */
type Operation = (options: readonly string[]) => Promise<Outcome> | undefined;

const withoutOptions =
  (operation: () => Promise<Outcome>): Operation =>
  (options) =>
    options.length === 0 ? operation() : undefined;

const withOption =
  (operation: (option: string) => Promise<Outcome>): Operation =>
  ([option, ...others]) =>
    option === undefined || others.length > 0 ? undefined : operation(option);

const OPERATIONS: Readonly<Record<string, Operation>> = {
  candidate: runCandidate,
  control: ([fault, ...others]) => (others.length === 0 ? runControl(fault) : undefined),
  endure: withOption(runEndurance),
  guard: withOption(runGuard),
  inventory: (options) =>
    options.every((option) => option === '--write') ? runInventory(options.length > 0) : undefined,
  measure: ([first, ...others]) =>
    first === '--candidate' ? runCandidateMeasure(others) : runMeasure(first === undefined ? [] : [first, ...others]),
  reference: withoutOptions(runReference),
  status: withoutOptions(runStatus),
  verify: runVerify,
};

const dispatch = ([name = '', ...options]: readonly string[]): Promise<Outcome> => {
  const outcome = Object.hasOwn(OPERATIONS, name) ? OPERATIONS[name]?.(options) : undefined;
  if (outcome === undefined) {
    process.stderr.write(USAGE);
    return Promise.resolve('invalid');
  }
  return outcome;
};

const run = async (args: readonly string[]): Promise<Outcome> => {
  try {
    return await dispatch(args);
  } catch (error) {
    const { code, detail, message } =
      error instanceof VerificationRefusal
        ? error
        : { code: 'harness.unexpected-error', detail: errorMessage(error), message: 'The harness itself failed.' };
    if (detail !== undefined) {
      report(detail);
    }
    print({ code, message, verdict: 'invalid' });
    return 'invalid';
  }
};

if (import.meta.main) {
  const outcome = await run(process.argv.slice(2));
  process.exitCode = EXIT_CODES[outcome];
  // Explicit, once the output is written: a check given up at its deadline may still hold the process.
  process.stdout.write('', () => process.exit(EXIT_CODES[outcome]));
}
