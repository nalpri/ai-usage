import { copyFile, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { comparedReference, heldToByPort, judgeCandidate, outcomeOf } from '../candidate/judge';
import { requestedOf } from '../candidate/request';
import { assertUnchanged, openCandidate } from '../candidate/tree';
import { type Check, type CheckContext, failed, judgeChallenges, passed, refusalOf } from '../checks';
import type { JsonValue } from '../digest';
import { CANDIDATE_MUTATIONS } from '../faults/candidate';
import { type Mutation, rejectionsExpectedOf } from '../faults/mutation';
import type { ReferenceTree } from '../reference/materialize';
import { VerificationRefusal } from '../refusal';
import { compareObservations, rejectionsOf } from '../replay/comparison';
import { withFault } from '../replay/faults';
import { missedCases } from '../replay/judge';
import { CANDIDATE_PROGRAMS, candidateAdapter } from '../replay/native-adapter';
import { withSandbox } from '../sandbox/sandbox';
import { quotaProviderPoll } from '../scenarios/quota-provider-poll';
import { SCENARIOS } from '../scenarios/scenarios';
import { storeMissing } from '../scenarios/store-missing';
import { buildStandIn } from '../stand-in/build';
import { loadApprovals } from '../traceability/approvals';
import { APPROVED_BEHAVIOURS } from '../traceability/approved-behaviours';
import { runBeside, runnerOf } from './comparisons';
import { definePacket } from './define';

const STAND_IN_TIMEOUT_MS = 240_000;
const PROGRAM_TIMEOUT_MS = 10_000;

/** A stand-in of its own for one check, which may then take a program away from it. */
const standInFor = async ({ temporaryDirectory }: CheckContext, tree: ReferenceTree): Promise<string> => {
  const directory = path.join(temporaryDirectory, 'candidate');
  await buildStandIn(tree, directory);
  return directory;
};

const standInPasses: Check = {
  id: 'H7.stand-in-passes',
  kind: 'requirement',
  run: async (context) => {
    const tree = await context.webTree();
    const candidate = await openCandidate(await standInFor(context, tree), tree.bun);
    const judgements = await judgeCandidate(tree, candidate.implementation, SCENARIOS, {
      approvals: await loadApprovals(),
      temporaryDirectory: context.temporaryDirectory,
    });
    await assertUnchanged(candidate);
    const wrong = judgements.filter(({ verdict }) => verdict !== 'pass');
    return outcomeOf(judgements) === 'pass'
      ? passed('candidate.passes', { scenarios: judgements.map(({ scenario }) => scenario) })
      : failed('candidate.false-difference', wrong as unknown as JsonValue);
  },
  timeoutMs: STAND_IN_TIMEOUT_MS,
};

const detectsCandidateMutations: Check = {
  id: 'H7.detects-candidate-mutations',
  isLeftOutOfFastRun: true,
  kind: 'challenge',
  run: async (context) => {
    const tree = await context.webTree();
    const { implementation } = await openCandidate(await standInFor(context, tree), tree.bun);
    const held = new Map(CANDIDATE_MUTATIONS.map(({ scenario }) => [scenario, heldToByPort(scenario)]));
    const others = await Promise.all(
      CANDIDATE_MUTATIONS.map(async ({ fault, scenario }: Mutation) => ({
        implementation: { ...implementation, ...(await withFault(implementation, fault)) },
        scenario: held.get(scenario) ?? scenario,
      })),
    );
    const pairs = await runBeside(context, await comparedReference(tree), others);
    return judgeChallenges(
      pairs.map(({ candidate, reference, scenario }, index) => {
        const mutation = CANDIDATE_MUTATIONS[index] as Mutation;
        return {
          expected: rejectionsExpectedOf(mutation),
          fault: mutation.id,
          observed: rejectionsOf(compareObservations(scenario, reference, candidate)),
        };
      }),
    );
  },
  timeoutMs: STAND_IN_TIMEOUT_MS,
};

const holdsToDecisions: Check = {
  id: 'H7.holds-to-decisions',
  kind: 'challenge',
  run: async (context) => {
    const tree = await context.webTree();
    const decided = SCENARIOS.filter(({ portCases = [] }) => portCases.length > 0);
    const { adapter } = await comparedReference(tree);
    const run = runnerOf(context);
    const missed = await Promise.all(
      decided.map(async (scenario) =>
        // Of the reference as it is pinned: what only a port is held to is what the reference does not do.
        missedCases({ ...scenario, cases: scenario.portCases ?? [] }, await run(scenario, { adapter, tree })),
      ),
    );
    return judgeChallenges([
      {
        expected: APPROVED_BEHAVIOURS.flatMap(({ cases }) =>
          cases.map((identity) => ({ code: 'candidate.decided', identity })),
        ),
        fault: 'the reference, which nothing was decided for',
        observed: missed.flat().map(({ id }) => ({ code: 'candidate.decided', identity: id })),
      },
    ]);
  },
};

const rejectsAbsentProgram: Check = {
  id: 'H7.rejects-absent-program',
  kind: 'challenge',
  run: async (context) => {
    const tree = await context.webTree();
    const directory = await standInFor(context, tree);
    await rm(path.join(directory, CANDIDATE_PROGRAMS.web));
    const { implementation } = await openCandidate(directory, tree.bun);
    const scenarios = [storeMissing, quotaProviderPoll];
    const judgements = await judgeCandidate(tree, implementation, scenarios, {
      approvals: [],
      temporaryDirectory: context.temporaryDirectory,
    });
    return judgeChallenges([
      {
        expected: [
          { code: 'fail', identity: storeMissing.id },
          // It asks no page, so it needs no page server.
          { code: 'pass', identity: quotaProviderPoll.id },
        ],
        fault: 'no page server',
        observed: judgements.map(({ scenario, verdict }) => ({ code: verdict, identity: scenario })),
      },
    ]);
  },
};

const loadsNativePrograms: Check = {
  id: 'H7.loads-native-programs',
  kind: 'requirement',
  run: async (context) => {
    const { bun } = await context.webTree();
    const directory = path.join(context.temporaryDirectory, 'candidate');
    await mkdir(path.join(directory, 'bin'), { recursive: true });
    // A program of the host that the sandbox does not need, so that nothing else brings its libraries along.
    const program = Bun.which('git');
    if (program === null) {
      throw new VerificationRefusal('sandbox.unavailable', 'There is no git on this machine.');
    }
    await copyFile(await realpath(program), path.join(directory, CANDIDATE_PROGRAMS.commandLine));
    await writeFile(
      path.join(directory, 'candidate.json'),
      JSON.stringify({ binaries: ['ai-usage'], commit: null, profile: 'release', verification: true, version: 1 }),
    );
    const { implementation } = await openCandidate(directory, bun);
    const { exitCode, stdout } = await withSandbox(
      {
        ...implementation,
        layout: candidateAdapter.places,
        root: path.join(context.temporaryDirectory, 'run'),
      },
      (sandbox) =>
        sandbox.run({
          command: [path.posix.join(candidateAdapter.places.product, CANDIDATE_PROGRAMS.commandLine), '--version'],
          timeoutMs: PROGRAM_TIMEOUT_MS,
        }),
    );
    return exitCode === 0 && stdout.startsWith('git version ')
      ? passed('candidate.loads')
      : failed('candidate.does-not-load', { exitCode });
  },
};

const refusesInvalidRequests: Check = {
  id: 'H7.refuses-invalid-requests',
  kind: 'challenge',
  run: async ({ repository, temporaryDirectory }) => {
    const candidateWith = async (name: string, content: string): Promise<string> => {
      const directory = path.join(temporaryDirectory, name);
      await mkdir(directory);
      await writeFile(path.join(directory, 'candidate.json'), content);
      return directory;
    };
    const record = { binaries: [], commit: null, profile: 'release', verification: false, version: 1 };
    const opening = async (directory: string) => refusalOf(() => openCandidate(directory, '/nowhere/bun'));
    const requesting = (...options: string[]) => refusalOf(() => requestedOf(options, repository));
    return judgeChallenges([
      {
        expected: { code: 'candidate.not-found' },
        fault: 'no directory',
        observed: await opening(path.join(temporaryDirectory, 'none')),
      },
      {
        expected: { code: 'candidate.without-seams' },
        fault: 'built without the seams',
        observed: await opening(await candidateWith('plain', JSON.stringify(record))),
      },
      {
        expected: { code: 'candidate.invalid-record' },
        fault: 'record of another version',
        observed: await opening(await candidateWith('other', JSON.stringify({ ...record, version: 2 }))),
      },
      {
        expected: { code: 'candidate.unknown-scenario' },
        fault: 'scenario that does not exist',
        observed: await requesting(temporaryDirectory, 'quota.none'),
      },
      {
        expected: { code: 'candidate.keeps-in-repository' },
        fault: 'observations kept in the repository',
        observed: await requesting(temporaryDirectory, '--keep', path.join(repository, 'new', 'kept')),
      },
      {
        expected: { code: 'candidate.invalid-options' },
        fault: 'option nobody knows',
        observed: await requesting(temporaryDirectory, '--approve'),
      },
    ]);
  },
};

export const h7 = definePacket(import.meta.path, [
  standInPasses,
  holdsToDecisions,
  loadsNativePrograms,
  rejectsAbsentProgram,
  refusesInvalidRequests,
  detectsCandidateMutations,
]);
