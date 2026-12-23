import { appendFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Check, type CheckContext, failed, judgeChallenges, passed, refusalOf } from '../checks';
import type { ReferenceTree } from '../reference/materialize';
import { assertBuilt, copyTree } from '../reference/web-build';
import type { Action } from '../replay/action';
import { type Adapter, referenceAdapter } from '../replay/adapter';
import { describeDifferences, missedCases, observationDifferences, rejectDisagreement } from '../replay/judge';
import { type ReplayOptions, replay, type Scenario } from '../replay/replay';
import { INNER } from '../sandbox/environment';
import { engineCommandRefusal } from '../scenarios/engine-command-refusal';
import { quotaProviderPoll } from '../scenarios/quota-provider-poll';
import { quotaTwoAccounts } from '../scenarios/quota-two-accounts';
import { quotaWindowCoverage } from '../scenarios/quota-window-coverage';
import { reportPinnedRevision } from '../scenarios/report-pinned-revision';
import { claudeTranscript, codexTool } from '../scenarios/synthetic';
import { definePacket } from './define';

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

const place = ({ temporaryDirectory }: CheckContext, name: string, tree: ReferenceTree): ReplayOptions => ({
  adapter: referenceAdapter,
  root: path.join(temporaryDirectory, name),
  tree,
});

/** Two clean runs at once: they must agree with each other, then with what the scenario expects. */
const scenarioCheck = (scenario: Scenario): Check => ({
  id: `H2.${scenario.id.replaceAll('.', '-')}`,
  kind: 'requirement',
  run: async (context) => {
    const tree = await context.webTree();
    const [first, second] = await Promise.all([
      replay(scenario, place(context, 'first', tree)),
      replay(scenario, place(context, 'second', tree)),
    ]);
    const disagreements = observationDifferences(first, second);
    if (disagreements.length > 0) {
      return failed('replay.runs-disagree', { differences: describeDifferences(disagreements) });
    }
    const [missed] = missedCases(scenario, first);
    if (missed !== undefined) {
      return failed('replay.unexpected-result', {
        case: missed.id,
        differences: describeDifferences(missed.differences),
      });
    }
    return passed('replay.agrees', {
      actions: first.actions.length,
      cases: scenario.cases.map(({ id }) => id),
      fixtureSha256: first.fixtureSha256,
    });
  },
});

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
      replay(pollReporting(tools), place(context, name, tree));
    const [usual, other, broken] = await Promise.all([
      run('usual', { codex: codexTool(20, RESETS_AT) }),
      run('other', { codex: codexTool(21, RESETS_AT) }),
      run('broken', { codex: { code: 1, kind: 'exit', stderr: '', stdout: '' } }),
    ]);
    // The fixtures differ by construction. The observations must differ without their help.
    const expected = { code: 'replay.runs-disagree', identity: quotaProviderPoll.id };
    const observedBeside = (observation: typeof usual) =>
      rejectDisagreement(usual, { ...observation, fixtureSha256: usual.fixtureSha256 });
    return judgeChallenges([
      { expected, fault: 'provider that reports one percent more in one run', observed: observedBeside(other) },
      { expected, fault: 'provider that fails in one run', observed: observedBeside(broken) },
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

const detectsModifiedFixture: Check = {
  id: 'H2.detects-modified-fixture',
  kind: 'challenge',
  run: async (context) => {
    const tree = await context.webTree();
    const files = claudeTranscript(HISTORY);
    const [source = ''] = Object.keys(files).map((file) => JSON.stringify(`${INNER.home}/${file}`));
    const action: Action = { kind: 'store' };
    const scenario: Scenario = {
      cases: [],
      fixture: { files, id: 'fixture.modified', tools: {}, version: 1 },
      id: 'fixture.modified',
      perform: async ({ play }) => {
        await play('read', action, HISTORY.at);
      },
    };
    const programs = {
      'one byte appended to a source': `require('node:fs').appendFileSync(${source}, '\\n')`,
      'source made readable by others': `require('node:fs').chmodSync(${source}, 0o644)`,
      'source removed': `require('node:fs').rmSync(${source})`,
    };
    const outcomes = await Promise.all(
      Object.entries(programs).map(async ([fault, program], index) => ({
        expected: { code: 'replay.fixture-modified' },
        fault,
        observed: await refusalOf(() =>
          replay(scenario, { ...place(context, `run-${index}`, tree), adapter: oversteppingAdapter(program) }),
        ),
      })),
    );
    return judgeChallenges(outcomes);
  },
};

const ALTERED_WEB_OUTPUT = 'apps/web/.output-build/sveltekit/server/index.js';

const rejectsAlteredWebBuild: Check = {
  id: 'H2.rejects-altered-web-build',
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

export const h2 = definePacket(import.meta.path, [
  webReference,
  scenarioCheck(quotaWindowCoverage),
  scenarioCheck(quotaTwoAccounts),
  scenarioCheck(quotaProviderPoll),
  scenarioCheck(reportPinnedRevision),
  scenarioCheck(engineCommandRefusal),
  detectsDisagreement,
  detectsModifiedFixture,
  rejectsAlteredWebBuild,
]);
