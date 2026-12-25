import { copyFile, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { comparedReference, judgeCandidate, outcomeOf } from '../candidate/judge';
import { makeKept, requestedOf } from '../candidate/request';
import { type Candidate, openCandidate, openLikeReference } from '../candidate/tree';
import { type Check, type CheckContext, failed, judgeChallenges, passed, refusalOf } from '../checks';
import type { JsonValue } from '../digest';
import {
  CANDIDATE_MUTATIONS,
  LOG_THAT_LOSES_ALL,
  OPENCODE_EMPTIED,
  OPENCODE_ENDED,
  SILENT_SERVER,
  STORE_DESTROYED,
  STORE_REPLACED_BY_DIRECTORY,
  UNREADABLE_ANSWERS,
  UNREPEATABLE_LOG,
} from '../faults/candidate';
import { type Mutation, rejectionsExpectedOf } from '../faults/mutation';
import type { ReferenceTree } from '../reference/materialize';
import { VerificationRefusal } from '../refusal';
import { recordOf, valueAt } from '../replay/action';
import { type Alteration, withAlteration } from '../replay/alterations';
import { compareObservations, placesOf, rejectionsOf } from '../replay/comparison';
import { withFault } from '../replay/faults';
import { missedCases } from '../replay/judge';
import { CANDIDATE_PROGRAMS, candidateAdapter } from '../replay/native-adapter';
import type { Scenario } from '../replay/replay';
import { withSandbox } from '../sandbox/sandbox';
import { collectionOpencodeHistories } from '../scenarios/collection-opencode-histories';
import { quotaProviderPoll } from '../scenarios/quota-provider-poll';
import { quotaTwoAccounts } from '../scenarios/quota-two-accounts';
import { quotaWindowCoverage } from '../scenarios/quota-window-coverage';
import { SCENARIOS } from '../scenarios/scenarios';
import { storeMissing } from '../scenarios/store-missing';
import { buildStandIn } from '../stand-in/build';
import { loadApprovals } from '../traceability/approvals';
import { APPROVED_BEHAVIOURS, heldToByPort } from '../traceability/approved-behaviours';
import { comparingCheck, runBeside, runnerOf, timeoutFor } from './comparisons';
import { definePacket } from './define';

/** A judgement runs the reference once and the candidate twice. */
const RUNS_PER_JUDGEMENT = 3;
const PROGRAM_TIMEOUT_MS = 10_000;
/** How a program ends that starts another one and does not find it. */
const NOT_FOUND = 127;

/** A stand-in of its own for one check, which may first take something away from it or put something in it. */
const openStandIn = async (
  { temporaryDirectory }: CheckContext,
  tree: ReferenceTree,
  alter: (directory: string) => Promise<void> = () => Promise.resolve(),
): Promise<Candidate> => {
  const built = path.join(temporaryDirectory, 'built');
  await buildStandIn(tree, built);
  await alter(built);
  return openLikeReference(built, tree, temporaryDirectory);
};

const standInPasses: Check = {
  id: 'H8.stand-in-passes',
  kind: 'requirement',
  run: async (context) => {
    const tree = await context.webTree();
    const candidate = await openStandIn(context, tree);
    const judgements = await judgeCandidate(tree, candidate.implementation, SCENARIOS, {
      approvals: await loadApprovals(),
      temporaryDirectory: context.temporaryDirectory,
    });
    const wrong = judgements.filter(({ verdict }) => verdict !== 'pass');
    return outcomeOf(judgements, SCENARIOS) === 'pass'
      ? passed('candidate.passes', {
          cases: Object.fromEntries(judgements.map(({ cases, scenario }) => [scenario, cases.length])),
        })
      : failed('candidate.false-difference', wrong as unknown as JsonValue);
  },
  timeoutMs: timeoutFor(RUNS_PER_JUDGEMENT * SCENARIOS.length),
};

const detectsCandidateMutations = comparingCheck({
  faults: CANDIDATE_MUTATIONS.map(({ id }) => id),
  id: 'H8.detects-candidate-mutations',
  isLeftOutOfFastRun: true,
  kind: 'challenge',
  replays: 2 * CANDIDATE_MUTATIONS.length,
  run: async (context) => {
    const tree = await context.webTree();
    const { implementation } = await openStandIn(context, tree);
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
        const discrepancies = compareObservations(scenario, reference, candidate);
        return {
          expected: rejectionsExpectedOf(mutation),
          fault: mutation.id,
          observed: rejectionsOf(discrepancies),
          places: placesOf(discrepancies),
        };
      }),
    );
  },
});

const holdsToDecisions: Check = {
  id: 'H8.holds-to-decisions',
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
  id: 'H8.rejects-absent-program',
  kind: 'challenge',
  run: async (context) => {
    const tree = await context.webTree();
    const { implementation } = await openStandIn(context, tree, (directory) =>
      rm(path.join(directory, CANDIDATE_PROGRAMS.web)),
    );
    const scenarios = [storeMissing, quotaProviderPoll];
    const judgements = await judgeCandidate(tree, implementation, scenarios, {
      approvals: [],
      temporaryDirectory: context.temporaryDirectory,
    });
    const again = path.join(context.temporaryDirectory, 'again');
    await mkdir(again);
    const seen = await runnerOf({ temporaryDirectory: again })(storeMissing, implementation);
    const { exitCode, stderr } = valueAt(recordOf(seen, 'pages').result, ['server']) as Record<string, JsonValue>;
    const isMissing = exitCode === NOT_FOUND && String(stderr).includes(CANDIDATE_PROGRAMS.web);
    return judgeChallenges([
      {
        expected: [
          { code: 'fail', identity: storeMissing.id },
          { code: 'invariant', identity: 'store.missing/endings' },
          { code: 'invariant', identity: 'store.missing/pages' },
          { code: 'parity.result', identity: 'store.missing/parity/pages' },
          { code: 'program.not-found', identity: 'pages' },
          // It asks no page, so it needs no page server.
          { code: 'pass', identity: quotaProviderPoll.id },
        ],
        fault: 'no page server',
        observed: [
          ...judgements.flatMap(({ rejections, scenario, verdict }) => [
            { code: verdict, identity: scenario },
            ...rejections,
          ]),
          ...(isMissing ? [{ code: 'program.not-found', identity: 'pages' }] : []),
        ],
      },
    ]);
  },
};

const judgesEachScenarioAlone: Check = {
  id: 'H8.judges-each-scenario-alone',
  isLeftOutOfFastRun: true,
  kind: 'challenge',
  run: async (context) => {
    const tree = await context.webTree();
    const { implementation } = await openStandIn(context, tree);
    const rejectionsWith = async (name: string, alterations: readonly Alteration[], scenarios: readonly Scenario[]) => {
      let altered = implementation.tree;
      for (const alteration of alterations) {
        altered = await withAlteration(altered, alteration);
      }
      const temporaryDirectory = path.join(context.temporaryDirectory, name);
      await mkdir(temporaryDirectory);
      const judged = await judgeCandidate(tree, { ...implementation, tree: altered }, scenarios, {
        approvals: [],
        temporaryDirectory,
      });
      return judged.flatMap(({ rejections, scenario, verdict }) => [
        { code: verdict, identity: scenario },
        ...rejections,
      ]);
    };
    return judgeChallenges([
      {
        expected: [
          { code: 'fail', identity: quotaWindowCoverage.id },
          { code: 'invariant', identity: 'quota.window-coverage/history' },
          { code: 'invariant', identity: 'quota.window-coverage/graph' },
          { code: 'parity.result', identity: 'quota.window-coverage/parity/history' },
          { code: 'parity.result', identity: 'quota.window-coverage/parity/plot' },
          { code: 'fail', identity: quotaTwoAccounts.id },
          { code: 'invariant', identity: 'quota.two-accounts/history' },
          { code: 'parity.result', identity: 'quota.two-accounts/parity/history' },
          { code: 'pass', identity: storeMissing.id },
        ],
        fault: 'answers that no scenario can read',
        observed: await rejectionsWith('unreadable', UNREADABLE_ANSWERS, [
          quotaWindowCoverage,
          quotaTwoAccounts,
          storeMissing,
        ]),
      },
      {
        expected: [
          { code: 'fail', identity: quotaTwoAccounts.id },
          { code: 'replay.runs-disagree', identity: 'quota.two-accounts/parity/feed' },
        ],
        fault: 'command that never does the same twice',
        observed: await rejectionsWith('unrepeatable', [UNREPEATABLE_LOG], [quotaTwoAccounts]),
      },
      {
        expected: [
          { code: 'fail', identity: quotaTwoAccounts.id },
          { code: 'replay.runs-disagree', identity: 'quota.two-accounts/parity/feed' },
          { code: 'invariant', identity: 'quota.two-accounts/history' },
          { code: 'parity.result', identity: 'quota.two-accounts/parity/history' },
        ],
        fault: 'command that never does the same twice beside one with another answer',
        observed: await rejectionsWith('both', [UNREPEATABLE_LOG, ...UNREADABLE_ANSWERS], [quotaTwoAccounts]),
      },
      {
        expected: [
          { code: 'fail', identity: quotaTwoAccounts.id },
          { code: 'candidate.slow-log', identity: quotaTwoAccounts.id },
        ],
        fault: 'log that loses every record',
        observed: await rejectionsWith('lost-log', [LOG_THAT_LOSES_ALL], [quotaTwoAccounts]),
      },
      {
        expected: [
          { code: 'fail', identity: storeMissing.id },
          { code: 'replay.probe-failed' },
          // It asks no page.
          { code: 'pass', identity: quotaProviderPoll.id },
        ],
        fault: 'page server that never listens',
        observed: await rejectionsWith('silent', [SILENT_SERVER], [storeMissing, quotaProviderPoll]),
      },
      {
        expected: [
          { code: 'fail', identity: quotaTwoAccounts.id },
          { code: 'invariant', identity: 'quota.two-accounts/endings' },
          { code: 'invariant', identity: 'quota.two-accounts/unsound-stores' },
          { code: 'invariant', identity: 'quota.two-accounts/feed' },
          { code: 'parity.result', identity: 'quota.two-accounts/parity/feed' },
          { code: 'parity.stored', identity: 'quota.two-accounts/parity/feed' },
        ],
        fault: 'command that destroys the store',
        observed: await rejectionsWith('destroyed', [STORE_DESTROYED], [quotaTwoAccounts]),
      },
      {
        expected: [{ code: 'fail', identity: quotaTwoAccounts.id }, { code: 'replay.store-unreadable' }],
        fault: 'command that puts a directory in the place of the store',
        observed: await rejectionsWith('replaced', [STORE_REPLACED_BY_DIRECTORY], [quotaTwoAccounts]),
      },
      {
        expected: [{ code: 'fail', identity: collectionOpencodeHistories.id }, { code: 'replay.program-ended' }],
        fault: 'collection that ends the program whose database it reads',
        observed: await rejectionsWith('ended', [OPENCODE_ENDED], [collectionOpencodeHistories]),
      },
      {
        expected: [{ code: 'fail', identity: collectionOpencodeHistories.id }, { code: 'replay.program-not-started' }],
        fault: 'collection that empties the database it reads',
        observed: await rejectionsWith('emptied', [OPENCODE_EMPTIED], [collectionOpencodeHistories]),
      },
    ]);
  },
  timeoutMs: timeoutFor(12 * RUNS_PER_JUDGEMENT),
};

const loadsNativePrograms: Check = {
  id: 'H8.loads-native-programs',
  kind: 'requirement',
  run: async (context) => {
    const tree = await context.webTree();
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
    const { implementation } = await openCandidate(
      directory,
      { bun: tree.bun, configuration: {} },
      path.join(context.temporaryDirectory, 'copy'),
    );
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
  id: 'H8.refuses-invalid-requests',
  kind: 'challenge',
  run: async ({ repository, temporaryDirectory }) => {
    const candidateWith = async (name: string, content: string): Promise<string> => {
      const directory = path.join(temporaryDirectory, name);
      await mkdir(directory);
      await writeFile(path.join(directory, 'candidate.json'), content);
      return directory;
    };
    const record = { binaries: [], commit: null, profile: 'release', verification: false, version: 1 };
    let opened = 0;
    const given = { bun: '/nowhere/bun', configuration: {} };
    const opening = (directory: string) => {
      opened += 1;
      return refusalOf(() => openCandidate(directory, given, path.join(temporaryDirectory, `copy-${opened}`)));
    };
    const withLink = async (): Promise<string> => {
      const directory = await candidateWith('linked', JSON.stringify({ ...record, verification: true }));
      await symlink(path.join(repository, 'package.json'), path.join(directory, 'web'));
      return directory;
    };
    const withConfiguration = async (): Promise<string> => {
      const directory = await candidateWith('configured', JSON.stringify({ ...record, verification: true }));
      await writeFile(path.join(directory, 'ai-usage.config.json'), '{}');
      return directory;
    };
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
        expected: { code: 'candidate.unexpected-entry' },
        fault: 'link to a file outside the candidate',
        observed: await opening(await withLink()),
      },
      {
        expected: { code: 'candidate.brings-configuration' },
        fault: 'configuration of its own',
        observed: await opening(await withConfiguration()),
      },
      {
        expected: { code: 'candidate.keep-not-fresh' },
        fault: 'observations kept over the files of somebody else',
        observed: await refusalOf(() => makeKept(temporaryDirectory, '/nowhere')),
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

export const h8 = definePacket(import.meta.path, [
  standInPasses,
  holdsToDecisions,
  loadsNativePrograms,
  rejectsAbsentProgram,
  refusesInvalidRequests,
  detectsCandidateMutations,
  judgesEachScenarioAlone,
]);
