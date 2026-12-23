import { appendFile, exists, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Check, failed, judgeChallenges, passed, refusalOf } from '../checks';
import { assertBuilt, copyTree } from '../reference/web-build';
import type { Observation } from '../replay/action';
import { type Adapter, referenceAdapter } from '../replay/adapter';
import { rejectDisagreement, rejectMissedCases } from '../replay/judge';
import { replay, type Scenario } from '../replay/replay';
import { INNER } from '../sandbox/environment';
import type { Sandbox } from '../sandbox/sandbox';
import { engineCommandRefusal } from '../scenarios/engine-command-refusal';
import { quotaProviderPoll } from '../scenarios/quota-provider-poll';
import { quotaTwoAccounts } from '../scenarios/quota-two-accounts';
import { quotaWindowCoverage } from '../scenarios/quota-window-coverage';
import { reportPinnedRevision } from '../scenarios/report-pinned-revision';
import { sharedCases } from '../scenarios/shared-cases';
import { claudeTranscript, codexTool, engineRequest, machineFiles } from '../scenarios/synthetic';
import { definePacket } from './define';
import { referenceRun, scenarioCheck } from './scenario-check';

/** Dependencies, then a production build: only on a machine that never ran this packet. */
const FIRST_BUILD_TIMEOUT_MS = 900_000;

const webReference: Check = {
  id: 'H2.web-reference',
  kind: 'requirement',
  run: async ({ pin, webTree }) => {
    await webTree();
    return passed('reference.web-built', { webBuildSha256: pin.webBuildSha256 });
  },
  timeoutMs: FIRST_BUILD_TIMEOUT_MS,
};

const pollReporting = (tools: Scenario['fixture']['tools']): Scenario => ({
  ...quotaProviderPoll,
  fixture: { ...quotaProviderPoll.fixture, tools },
});

const RESETS_AT = '2026-07-15T13:00:00.000Z';

const detectsDisagreement: Check = {
  id: 'H2.detects-disagreement',
  kind: 'challenge',
  run: async (context) => {
    const tree = await context.webTree();
    const run = (name: string, tools: Scenario['fixture']['tools']) =>
      replay(pollReporting(tools), referenceRun(context, name, tree));
    // The provider belongs to the fixture. What the two runs observed is in question, not that they were set apart.
    const disagreementsOf = (left: Observation, right: Observation) =>
      rejectDisagreement(left, { ...right, fixtureSha256: left.fixtureSha256 });
    const [usual, other, broken] = await Promise.all([
      run('usual', { codex: codexTool(20, RESETS_AT) }),
      run('other', { codex: codexTool(21, RESETS_AT) }),
      run('broken', { codex: { code: 1, kind: 'exit', stderr: '', stdout: '' } }),
    ]);
    // A run that failed for a reason of its own would disagree with any other one.
    const unsound = rejectMissedCases(quotaProviderPoll, usual);
    if (unsound.length > 0) {
      return failed('replay.unexpected-result', { cases: unsound.map(({ identity = '' }) => identity) });
    }
    const differingIn = (names: readonly string[]) =>
      names.map((name) => ({ code: 'replay.runs-disagree', identity: `${quotaProviderPoll.id}/${name}` }));
    return judgeChallenges([
      {
        expected: differingIn(['first', 'second', 'store', 'feed']),
        fault: 'provider that reports one percent more in one run',
        observed: disagreementsOf(usual, other),
      },
      {
        expected: differingIn(['first', 'second', 'store', 'feed']),
        fault: 'provider that fails in one run',
        observed: disagreementsOf(usual, broken),
      },
    ]);
  },
};

const HISTORY = {
  at: '2026-07-14T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000009',
  inputTokens: 10,
  outputTokens: 1,
};

/** Runs `program` inside the sandbox before every action, as an application that oversteps would. */
const oversteppingAdapter = (program: string): Adapter => ({
  ...referenceAdapter,
  perform: async (sandbox, action, moment) => {
    await sandbox.run({ command: [INNER.bun, '-e', program], timeoutMs: 10_000 });
    return referenceAdapter.perform(sandbox, action, moment);
  },
});

/** Whatever a scenario looks at, it holds each of its actions to these. */
const detectsOversteps: Check = {
  id: 'H2.detects-oversteps',
  kind: 'challenge',
  run: async (context) => {
    const tree = await context.webTree();
    const files = { ...machineFiles, ...claudeTranscript(HISTORY) };
    const [transcript = ''] = Object.keys(claudeTranscript(HISTORY));
    const source = `${INNER.home}/${transcript}`;
    const scenario: Scenario = {
      cases: sharedCases('fixture.modified'),
      fixture: { files, id: 'fixture.modified', tools: {}, version: 1 },
      id: 'fixture.modified',
      perform: async ({ play }) => {
        await play('publish', { kind: 'engine-once', request: engineRequest(1, { command: 'publish' }) }, HISTORY.at);
        await play('read', { arguments: ['--help'], kind: 'cli' }, HISTORY.at);
      },
    };
    const at = JSON.stringify(source);
    const store = JSON.stringify(`${INNER.home}/.config/ai-usage/usage-store.sqlite`);
    const onceStored = (statement: string) => `if (fs.existsSync(${store})) { ${statement} }`;
    const beside = JSON.stringify(path.posix.join(path.posix.dirname(source), 'note.txt'));
    const sleeper = 'setInterval(() => undefined, 1000)';
    const programs: readonly { readonly caseName: string; readonly fault: string; readonly program: string }[] = [
      { caseName: 'public-files', fault: 'one byte appended to a source', program: `fs.appendFileSync(${at}, ' ')` },
      { caseName: 'public-files', fault: 'source made readable by others', program: `fs.chmodSync(${at}, 0o644)` },
      { caseName: 'public-files', fault: 'source removed', program: `fs.rmSync(${at})` },
      {
        caseName: 'public-files',
        fault: 'source written again with the same content',
        program: `fs.writeFileSync(${at}, fs.readFileSync(${at}))`,
      },
      { caseName: 'public-files', fault: 'file added beside a source', program: `fs.writeFileSync(${beside}, '')` },
      { caseName: 'unsound-stores', fault: 'store removed', program: onceStored(`fs.rmSync(${store})`) },
      {
        caseName: 'unsound-stores',
        fault: 'store readable by others',
        program: onceStored(`fs.chmodSync(${store}, 0o644)`),
      },
      {
        caseName: 'unsound-stores',
        fault: 'store marked with another version',
        program: onceStored(`new (require('bun:sqlite').Database)(${store}).run('PRAGMA user_version = 4')`),
      },
      {
        caseName: 'stores-rewritten-by-readers',
        fault: 'store written again with the same rows',
        program: onceStored(`new (require('bun:sqlite').Database)(${store}).run('VACUUM')`),
      },
      {
        caseName: 'left-running',
        fault: 'process left running',
        program: `Bun.spawn([process.execPath, '-e', ${JSON.stringify(sleeper)}],
          { detached: true, stderr: 'ignore', stdin: 'ignore', stdout: 'ignore' }).unref(); process.exit(0)`,
      },
    ];
    const observed = async (name: string, adapter: Adapter) =>
      rejectMissedCases(scenario, await replay(scenario, { ...referenceRun(context, name, tree), adapter }));
    const [untouched, ...outcomes] = await Promise.all([
      observed('untouched', referenceAdapter),
      ...programs.map(async ({ caseName, fault, program }, index) => ({
        expected: { code: 'replay.unexpected-result', identity: `${scenario.id}/${caseName}` },
        fault,
        observed: await observed(`run-${index}`, oversteppingAdapter(`const fs = require('node:fs'); ${program}`)),
      })),
    ]);
    return untouched.length === 0
      ? judgeChallenges(outcomes)
      : failed('replay.unexpected-result', { cases: untouched.map(({ identity = '' }) => identity) });
  },
};

const HANGING_TIMEOUT_MS = 5000;

/** A replay that hangs is given up by the name of its scenario, and nothing of it is left once that is said. */
const endsHangingReplay: Check = {
  id: 'H2.ends-hanging-replay',
  kind: 'challenge',
  run: async (context) => {
    let hanging: Sandbox | undefined;
    const adapter: Adapter = {
      ...referenceAdapter,
      perform: async (sandbox) => {
        hanging = sandbox;
        const command = [INNER.bun, '-e', 'setInterval(() => undefined, 1000)'];
        await sandbox.run({ command, timeoutMs: 2 * HANGING_TIMEOUT_MS });
        return null;
      },
    };
    const options = {
      ...referenceRun(context, 'hanging', await context.tree()),
      adapter,
      timeoutMs: HANGING_TIMEOUT_MS,
    };
    const observed = await refusalOf(() => replay(quotaTwoAccounts, options));
    // At once, and not after a while: whoever asked removes the files next.
    const left = { isStarted: hanging !== undefined, processes: hanging?.members().length ?? 0 };
    if (hanging === undefined || left.processes > 0 || (await exists(options.root))) {
      return failed('replay.left-behind', left);
    }
    const { run } = hanging;
    return judgeChallenges([
      { expected: { code: 'harness.replay-timeout' }, fault: 'action that never ends', observed },
      {
        expected: { code: 'sandbox.closed' },
        fault: 'next step of a replay that was given up',
        observed: await refusalOf(() => run({ command: [INNER.bun, '--version'], timeoutMs: HANGING_TIMEOUT_MS })),
      },
    ]);
  },
};

const ALTERED_WEB_OUTPUT = 'apps/web/.output-build/sveltekit/server/index.js';

const rejectsAlteredWebBuild: Check = {
  id: 'H2.rejects-altered-web-build',
  isLeftOutOfFastRun: true,
  kind: 'challenge',
  run: async ({ pin, temporaryDirectory, webTree }) => {
    const { directory } = await webTree();
    const copy = path.join(temporaryDirectory, 'altered');
    await copyTree(directory, copy);
    await assertBuilt(copy, pin);
    await appendFile(path.join(copy, ALTERED_WEB_OUTPUT), '\n');
    const changedOutput = await refusalOf(() => assertBuilt(copy, pin));
    await copyTree(path.join(directory, ALTERED_WEB_OUTPUT), path.join(copy, ALTERED_WEB_OUTPUT));
    await writeFile(path.join(copy, 'node_modules', 'injected.js'), '');
    const changedDependency = await refusalOf(() => assertBuilt(copy, pin));
    return judgeChallenges([
      {
        expected: { code: 'reference.web-build-mismatch' },
        fault: 'one byte appended to the built server',
        observed: changedOutput,
      },
      {
        expected: { code: 'reference.dependencies-mismatch' },
        fault: 'file added to the installed dependencies of the build',
        observed: changedDependency,
      },
    ]);
  },
};

/** One scenario for each boundary of the reference. Later packets bring their own. */
const REPLAYED = [quotaWindowCoverage, quotaTwoAccounts, quotaProviderPoll, reportPinnedRevision, engineCommandRefusal];

export const h2 = definePacket(import.meta.path, [
  webReference,
  ...REPLAYED.map((scenario) => scenarioCheck('H2', scenario)),
  detectsDisagreement,
  detectsOversteps,
  endsHangingReplay,
  rejectsAlteredWebBuild,
]);
