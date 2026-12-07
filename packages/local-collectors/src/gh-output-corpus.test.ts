/**
 * Corpus of what the GitHub collectors report for `gh` output (plan 148, packet D4), recorded on the
 * hand parsers before their Effect Schema conversion. Each case goes through the collector seam
 * (`observePullRequests`, `discoverPullRequests` with a bounded runner) and records the outcome and
 * its operator-facing message, or the fields that differ from the well-formed baseline. Any change
 * to a recorded line is a behaviour change on a format `gh` owns.
 */
import { describe, expect, test } from 'bun:test';
import { Effect } from 'effect';
import { discoverPullRequests } from './github-pull-request-discovery';
import { observePullRequests } from './github-pull-requests';
import {
  answeringRunner,
  type CliResponse,
  differences,
  hostileSweep,
  MALFORMED_BODIES,
  settle,
  singleMutations,
} from './test-fixtures/foreign-output-corpus';

const NOW = new Date('2026-10-21T21:00:00.000Z');
const TOKEN = { stdout: 'fixture-token\n' };
const VOLATILE_OBSERVATION_KEYS = ['accountLabel', 'discoveryRole', 'host', 'machineId', 'number', 'observedAt'];

const viewBase = {
  baseRefName: 'main',
  closedAt: null,
  createdAt: '2026-10-20T08:00:00Z',
  headRefName: 'feat/fixture',
  isCrossRepository: false,
  isDraft: false,
  mergeable: 'MERGEABLE',
  mergedAt: null,
  mergeStateStatus: 'CLEAN',
  reviewDecision: 'REVIEW_REQUIRED',
  state: 'OPEN',
  statusCheckRollup: [
    { __typename: 'CheckRun', conclusion: 'SUCCESS', name: 'verify', status: 'COMPLETED' },
    { __typename: 'StatusContext', context: 'ci/lint', state: 'SUCCESS' },
  ],
  title: 'Add the fixture view',
  updatedAt: '2026-10-21T18:30:00Z',
  url: 'https://github.com/fixture/project/pull/66',
};

const detailBase = {
  data: {
    repository: {
      pullRequest: {
        reviews: {
          nodes: [{ author: { login: 'reviewer-a' }, state: 'APPROVED', submittedAt: '2026-10-21T10:00:00Z' }],
          totalCount: 1,
        },
        reviewThreads: { nodes: [{ isResolved: false }, { isResolved: true }], totalCount: 2 },
        timelineItems: {
          nodes: [
            { __typename: 'ReadyForReviewEvent', actor: { login: 'author-a' }, createdAt: '2026-10-21T09:00:00Z' },
          ],
          totalCount: 1,
        },
      },
    },
  },
};

interface PullRequestScenario {
  readonly detail?: CliResponse;
  readonly rest?: CliResponse;
  readonly view: CliResponse;
}

const observeOne = async (scenario: PullRequestScenario): Promise<Record<string, unknown> | string> => {
  const run = answeringRunner((args) => {
    const command = args.slice(0, 2).join(' ');
    if (command === 'auth token') {
      return TOKEN;
    }
    if (command === 'pr view') {
      return scenario.view;
    }
    if (command === 'api graphql') {
      return scenario.detail ?? { stdout: JSON.stringify(detailBase) };
    }
    return args[0] === 'api' ? scenario.rest : undefined;
  });
  const batch = await settle(
    observePullRequests({
      links: [{ host: 'github.com', number: 66, repository: 'fixture/project' }],
      machineId: 'machine-a',
      now: () => NOW,
      run,
    }),
  );
  if (typeof batch === 'string') {
    return batch;
  }
  if (batch.observations.length !== 1) {
    return `observations=${String(batch.observations.length)}`;
  }
  const observation = batch.observations[0] as unknown as Record<string, unknown>;
  return Object.fromEntries(Object.entries(observation).filter(([key]) => !VOLATILE_OBSERVATION_KEYS.includes(key)));
};

const summarize = (baseline: Record<string, unknown>, result: Record<string, unknown> | string): string => {
  if (typeof result === 'string') {
    return result;
  }
  return result.outcome === 'observed'
    ? differences(baseline, result)
    : `${String(result.outcome)}: ${String(result.outcomeMessage)}`;
};

const baselineOf = async (scenario: PullRequestScenario): Promise<Record<string, unknown>> => {
  const result = await observeOne(scenario);
  if (typeof result === 'string') {
    throw new Error(`baseline died: ${result}`);
  }
  return result;
};

const padded = (prefix: string, length: number): string => prefix + 'x'.repeat(length - prefix.length);

/**
 * `value` wrapped in `depth` JSON arrays. The hand parser read a timestamp through its string form,
 * so a nested list of timestamp text read as its comma-joined text; these cases pin that it still does.
 */
const nestedIn = (value: unknown, depth: number): unknown => {
  let nested = value;
  for (let level = 0; level < depth; level += 1) {
    nested = [nested];
  }
  return nested;
};

/**
 * A timestamp list holding a plain object inside the parenthesized comment of an RFC 2822 date. The
 * hand parser read it through `String`, which gives `"<date> (,[object Object],)"`; the date parser
 * skips the comment, so `3dae8e5d` accepted it. An object is not a timestamp: the parsers now refuse it.
 */
const objectInDateComment = (iso: string): unknown => [`${new Date(iso).toUTCString()} (`, {}, ')'];

describe('gh pr view --json (parsePullRequestView)', () => {
  const viewCase = (body: unknown): PullRequestScenario => ({ view: { stdout: JSON.stringify(body) } });

  test('the well-formed view is observed with every field', async () => {
    expect(await baselineOf(viewCase(viewBase))).toMatchInlineSnapshot(`
      {
        "baseRef": "main",
        "checksRollup": "success",
        "closedAt": null,
        "createdAt": "2026-10-20T08:00:00.000Z",
        "crossRepository": false,
        "draft": false,
        "headRef": "feat/fixture",
        "history": {
          "complete": true,
          "items": [
            {
              "actor": "author-a",
              "at": "2026-10-21T09:00:00.000Z",
              "kind": "ready-for-review",
            },
            {
              "actor": "reviewer-a",
              "at": "2026-10-21T10:00:00.000Z",
              "kind": "approved",
            },
          ],
        },
        "mergeStateStatus": "CLEAN",
        "mergeable": "MERGEABLE",
        "mergedAt": null,
        "outcome": "observed",
        "outcomeMessage": null,
        "repository": "fixture/project",
        "reviewDecision": "REVIEW_REQUIRED",
        "state": "OPEN",
        "title": "Add the fixture view",
        "unresolvedReviewThreads": 1,
        "updatedAt": "2026-10-21T18:30:00.000Z",
        "url": "https://github.com/fixture/project/pull/66",
      }
    `);
  });

  test('single mutations of the view', async () => {
    const baseline = await baselineOf(viewCase(viewBase));
    const outcomes: Record<string, string> = {};
    for (const [name, body] of singleMutations(viewBase)) {
      outcomes[name] = summarize(baseline, await observeOne(viewCase(body)));
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "(root) + unknown key": "same as baseline",
        "baseRefName = \\"\\"": "baseRef=""",
        "baseRefName = \\"x\\"": "baseRef="x"",
        "baseRefName = 7": "invalid: gh returned an unexpected pull request shape",
        "baseRefName = []": "invalid: gh returned an unexpected pull request shape",
        "baseRefName = null": "invalid: gh returned an unexpected pull request shape",
        "baseRefName = true": "invalid: gh returned an unexpected pull request shape",
        "baseRefName = {toString:1}": "invalid: gh returned an unexpected pull request shape",
        "baseRefName = {}": "invalid: gh returned an unexpected pull request shape",
        "baseRefName removed": "invalid: gh returned an unexpected pull request shape",
        "closedAt = \\"\\"": "same as baseline",
        "closedAt = \\"x\\"": "outcomeMessage="Invalid lifecycle dates: closedAt"",
        "closedAt = 7": "closedAt="1970-01-01T00:00:00.007Z"",
        "closedAt = []": "outcomeMessage="Invalid lifecycle dates: closedAt"",
        "closedAt = null": "same as baseline",
        "closedAt = true": "outcomeMessage="Invalid lifecycle dates: closedAt"",
        "closedAt = {toString:1}": "outcomeMessage="Invalid lifecycle dates: closedAt"",
        "closedAt = {}": "outcomeMessage="Invalid lifecycle dates: closedAt"",
        "closedAt removed": "same as baseline",
        "createdAt = \\"\\"": "createdAt=null",
        "createdAt = \\"x\\"": "createdAt=null outcomeMessage="Invalid lifecycle dates: createdAt"",
        "createdAt = 7": "createdAt="1970-01-01T00:00:00.007Z"",
        "createdAt = []": "createdAt=null outcomeMessage="Invalid lifecycle dates: createdAt"",
        "createdAt = null": "createdAt=null",
        "createdAt = true": "createdAt=null outcomeMessage="Invalid lifecycle dates: createdAt"",
        "createdAt = {toString:1}": "createdAt=null outcomeMessage="Invalid lifecycle dates: createdAt"",
        "createdAt = {}": "createdAt=null outcomeMessage="Invalid lifecycle dates: createdAt"",
        "createdAt removed": "createdAt=null",
        "headRefName = \\"\\"": "headRef=""",
        "headRefName = \\"x\\"": "headRef="x"",
        "headRefName = 7": "invalid: gh returned an unexpected pull request shape",
        "headRefName = []": "invalid: gh returned an unexpected pull request shape",
        "headRefName = null": "invalid: gh returned an unexpected pull request shape",
        "headRefName = true": "invalid: gh returned an unexpected pull request shape",
        "headRefName = {toString:1}": "invalid: gh returned an unexpected pull request shape",
        "headRefName = {}": "invalid: gh returned an unexpected pull request shape",
        "headRefName removed": "invalid: gh returned an unexpected pull request shape",
        "isCrossRepository = \\"\\"": "crossRepository=absent",
        "isCrossRepository = \\"x\\"": "crossRepository=absent",
        "isCrossRepository = 7": "crossRepository=absent",
        "isCrossRepository = []": "crossRepository=absent",
        "isCrossRepository = null": "crossRepository=absent",
        "isCrossRepository = true": "crossRepository=true",
        "isCrossRepository = {toString:1}": "crossRepository=absent",
        "isCrossRepository = {}": "crossRepository=absent",
        "isCrossRepository removed": "crossRepository=absent",
        "isDraft = \\"\\"": "invalid: gh returned an unexpected pull request shape",
        "isDraft = \\"x\\"": "invalid: gh returned an unexpected pull request shape",
        "isDraft = 7": "invalid: gh returned an unexpected pull request shape",
        "isDraft = []": "invalid: gh returned an unexpected pull request shape",
        "isDraft = null": "invalid: gh returned an unexpected pull request shape",
        "isDraft = true": "draft=true",
        "isDraft = {toString:1}": "invalid: gh returned an unexpected pull request shape",
        "isDraft = {}": "invalid: gh returned an unexpected pull request shape",
        "isDraft removed": "invalid: gh returned an unexpected pull request shape",
        "mergeStateStatus = \\"\\"": "mergeStateStatus=""",
        "mergeStateStatus = \\"x\\"": "mergeStateStatus="x"",
        "mergeStateStatus = 7": "invalid: gh returned an unexpected pull request shape",
        "mergeStateStatus = []": "invalid: gh returned an unexpected pull request shape",
        "mergeStateStatus = null": "mergeStateStatus=null",
        "mergeStateStatus = true": "invalid: gh returned an unexpected pull request shape",
        "mergeStateStatus = {toString:1}": "invalid: gh returned an unexpected pull request shape",
        "mergeStateStatus = {}": "invalid: gh returned an unexpected pull request shape",
        "mergeStateStatus removed": "mergeStateStatus=null",
        "mergeable = \\"\\"": "invalid: gh returned an unexpected pull request shape",
        "mergeable = \\"x\\"": "invalid: gh returned an unexpected pull request shape",
        "mergeable = 7": "invalid: gh returned an unexpected pull request shape",
        "mergeable = []": "invalid: gh returned an unexpected pull request shape",
        "mergeable = null": "mergeable=null",
        "mergeable = true": "invalid: gh returned an unexpected pull request shape",
        "mergeable = {toString:1}": "invalid: gh returned an unexpected pull request shape",
        "mergeable = {}": "invalid: gh returned an unexpected pull request shape",
        "mergeable removed": "mergeable=null",
        "mergedAt = \\"\\"": "same as baseline",
        "mergedAt = \\"x\\"": "invalid: gh returned an unexpected pull request shape",
        "mergedAt = 7": "mergedAt="1970-01-01T00:00:00.007Z"",
        "mergedAt = []": "invalid: gh returned an unexpected pull request shape",
        "mergedAt = null": "same as baseline",
        "mergedAt = true": "invalid: gh returned an unexpected pull request shape",
        "mergedAt = {toString:1}": "invalid: gh returned an unexpected pull request shape",
        "mergedAt = {}": "invalid: gh returned an unexpected pull request shape",
        "mergedAt removed": "same as baseline",
        "reviewDecision = \\"\\"": "reviewDecision=null",
        "reviewDecision = \\"x\\"": "reviewDecision="x"",
        "reviewDecision = 7": "invalid: gh returned an unexpected pull request shape",
        "reviewDecision = []": "invalid: gh returned an unexpected pull request shape",
        "reviewDecision = null": "reviewDecision=null",
        "reviewDecision = true": "invalid: gh returned an unexpected pull request shape",
        "reviewDecision = {toString:1}": "invalid: gh returned an unexpected pull request shape",
        "reviewDecision = {}": "invalid: gh returned an unexpected pull request shape",
        "reviewDecision removed": "reviewDecision=null",
        "state = \\"\\"": "invalid: gh returned an unexpected pull request shape",
        "state = \\"x\\"": "invalid: gh returned an unexpected pull request shape",
        "state = 7": "invalid: gh returned an unexpected pull request shape",
        "state = []": "invalid: gh returned an unexpected pull request shape",
        "state = null": "invalid: gh returned an unexpected pull request shape",
        "state = true": "invalid: gh returned an unexpected pull request shape",
        "state = {toString:1}": "invalid: gh returned an unexpected pull request shape",
        "state = {}": "invalid: gh returned an unexpected pull request shape",
        "state removed": "invalid: gh returned an unexpected pull request shape",
        "statusCheckRollup = \\"\\"": "invalid: gh returned an unexpected pull request shape",
        "statusCheckRollup = \\"x\\"": "invalid: gh returned an unexpected pull request shape",
        "statusCheckRollup = 7": "invalid: gh returned an unexpected pull request shape",
        "statusCheckRollup = []": "checksRollup="unknown"",
        "statusCheckRollup = null": "checksRollup="unknown"",
        "statusCheckRollup = true": "invalid: gh returned an unexpected pull request shape",
        "statusCheckRollup = {toString:1}": "invalid: gh returned an unexpected pull request shape",
        "statusCheckRollup = {}": "invalid: gh returned an unexpected pull request shape",
        "statusCheckRollup removed": "checksRollup="unknown"",
        "statusCheckRollup.0 + unknown key": "same as baseline",
        "statusCheckRollup.0 = \\"\\"": "checksRollup="unknown"",
        "statusCheckRollup.0 = \\"x\\"": "checksRollup="unknown"",
        "statusCheckRollup.0 = 7": "checksRollup="unknown"",
        "statusCheckRollup.0 = []": "checksRollup="unknown"",
        "statusCheckRollup.0 = null": "checksRollup="unknown"",
        "statusCheckRollup.0 = true": "checksRollup="unknown"",
        "statusCheckRollup.0 = {toString:1}": "checksRollup="unknown"",
        "statusCheckRollup.0 = {}": "checksRollup="unknown"",
        "statusCheckRollup.0.__typename = \\"\\"": "same as baseline",
        "statusCheckRollup.0.__typename = \\"x\\"": "same as baseline",
        "statusCheckRollup.0.__typename = 7": "same as baseline",
        "statusCheckRollup.0.__typename = []": "same as baseline",
        "statusCheckRollup.0.__typename = null": "same as baseline",
        "statusCheckRollup.0.__typename = true": "same as baseline",
        "statusCheckRollup.0.__typename = {toString:1}": "same as baseline",
        "statusCheckRollup.0.__typename = {}": "same as baseline",
        "statusCheckRollup.0.__typename removed": "same as baseline",
        "statusCheckRollup.0.conclusion = \\"\\"": "checksRollup="unknown"",
        "statusCheckRollup.0.conclusion = \\"x\\"": "checksRollup="unknown"",
        "statusCheckRollup.0.conclusion = 7": "checksRollup="unknown"",
        "statusCheckRollup.0.conclusion = []": "checksRollup="unknown"",
        "statusCheckRollup.0.conclusion = null": "checksRollup="unknown"",
        "statusCheckRollup.0.conclusion = true": "checksRollup="unknown"",
        "statusCheckRollup.0.conclusion = {toString:1}": "checksRollup="unknown"",
        "statusCheckRollup.0.conclusion = {}": "checksRollup="unknown"",
        "statusCheckRollup.0.conclusion removed": "checksRollup="unknown"",
        "statusCheckRollup.0.name = \\"\\"": "same as baseline",
        "statusCheckRollup.0.name = \\"x\\"": "same as baseline",
        "statusCheckRollup.0.name = 7": "same as baseline",
        "statusCheckRollup.0.name = []": "same as baseline",
        "statusCheckRollup.0.name = null": "same as baseline",
        "statusCheckRollup.0.name = true": "same as baseline",
        "statusCheckRollup.0.name = {toString:1}": "same as baseline",
        "statusCheckRollup.0.name = {}": "same as baseline",
        "statusCheckRollup.0.name removed": "same as baseline",
        "statusCheckRollup.0.status = \\"\\"": "checksRollup="unknown"",
        "statusCheckRollup.0.status = \\"x\\"": "checksRollup="unknown"",
        "statusCheckRollup.0.status = 7": "checksRollup="unknown"",
        "statusCheckRollup.0.status = []": "checksRollup="unknown"",
        "statusCheckRollup.0.status = null": "checksRollup="unknown"",
        "statusCheckRollup.0.status = true": "checksRollup="unknown"",
        "statusCheckRollup.0.status = {toString:1}": "checksRollup="unknown"",
        "statusCheckRollup.0.status = {}": "checksRollup="unknown"",
        "statusCheckRollup.0.status removed": "checksRollup="unknown"",
        "statusCheckRollup.1 + unknown key": "same as baseline",
        "statusCheckRollup.1 = \\"\\"": "checksRollup="unknown"",
        "statusCheckRollup.1 = \\"x\\"": "checksRollup="unknown"",
        "statusCheckRollup.1 = 7": "checksRollup="unknown"",
        "statusCheckRollup.1 = []": "checksRollup="unknown"",
        "statusCheckRollup.1 = null": "checksRollup="unknown"",
        "statusCheckRollup.1 = true": "checksRollup="unknown"",
        "statusCheckRollup.1 = {toString:1}": "checksRollup="unknown"",
        "statusCheckRollup.1 = {}": "checksRollup="unknown"",
        "statusCheckRollup.1.__typename = \\"\\"": "same as baseline",
        "statusCheckRollup.1.__typename = \\"x\\"": "same as baseline",
        "statusCheckRollup.1.__typename = 7": "same as baseline",
        "statusCheckRollup.1.__typename = []": "same as baseline",
        "statusCheckRollup.1.__typename = null": "same as baseline",
        "statusCheckRollup.1.__typename = true": "same as baseline",
        "statusCheckRollup.1.__typename = {toString:1}": "same as baseline",
        "statusCheckRollup.1.__typename = {}": "same as baseline",
        "statusCheckRollup.1.__typename removed": "same as baseline",
        "statusCheckRollup.1.context = \\"\\"": "same as baseline",
        "statusCheckRollup.1.context = \\"x\\"": "same as baseline",
        "statusCheckRollup.1.context = 7": "same as baseline",
        "statusCheckRollup.1.context = []": "same as baseline",
        "statusCheckRollup.1.context = null": "same as baseline",
        "statusCheckRollup.1.context = true": "same as baseline",
        "statusCheckRollup.1.context = {toString:1}": "same as baseline",
        "statusCheckRollup.1.context = {}": "same as baseline",
        "statusCheckRollup.1.context removed": "same as baseline",
        "statusCheckRollup.1.state = \\"\\"": "checksRollup="unknown"",
        "statusCheckRollup.1.state = \\"x\\"": "checksRollup="unknown"",
        "statusCheckRollup.1.state = 7": "checksRollup="unknown"",
        "statusCheckRollup.1.state = []": "checksRollup="unknown"",
        "statusCheckRollup.1.state = null": "checksRollup="unknown"",
        "statusCheckRollup.1.state = true": "checksRollup="unknown"",
        "statusCheckRollup.1.state = {toString:1}": "checksRollup="unknown"",
        "statusCheckRollup.1.state = {}": "checksRollup="unknown"",
        "statusCheckRollup.1.state removed": "checksRollup="unknown"",
        "title = \\"\\"": "title=""",
        "title = \\"x\\"": "title="x"",
        "title = 7": "invalid: gh returned an unexpected pull request shape",
        "title = []": "invalid: gh returned an unexpected pull request shape",
        "title = null": "invalid: gh returned an unexpected pull request shape",
        "title = true": "invalid: gh returned an unexpected pull request shape",
        "title = {toString:1}": "invalid: gh returned an unexpected pull request shape",
        "title = {}": "invalid: gh returned an unexpected pull request shape",
        "title removed": "invalid: gh returned an unexpected pull request shape",
        "updatedAt = \\"\\"": "invalid: gh returned an unexpected pull request shape",
        "updatedAt = \\"x\\"": "invalid: gh returned an unexpected pull request shape",
        "updatedAt = 7": "updatedAt="1970-01-01T00:00:00.007Z"",
        "updatedAt = []": "invalid: gh returned an unexpected pull request shape",
        "updatedAt = null": "invalid: gh returned an unexpected pull request shape",
        "updatedAt = true": "invalid: gh returned an unexpected pull request shape",
        "updatedAt = {toString:1}": "invalid: gh returned an unexpected pull request shape",
        "updatedAt = {}": "invalid: gh returned an unexpected pull request shape",
        "updatedAt removed": "invalid: gh returned an unexpected pull request shape",
        "url = \\"\\"": "invalid: gh returned an unexpected pull request shape",
        "url = \\"x\\"": "invalid: gh returned an unexpected pull request shape",
        "url = 7": "invalid: gh returned an unexpected pull request shape",
        "url = []": "invalid: gh returned an unexpected pull request shape",
        "url = null": "invalid: gh returned an unexpected pull request shape",
        "url = true": "invalid: gh returned an unexpected pull request shape",
        "url = {toString:1}": "invalid: gh returned an unexpected pull request shape",
        "url = {}": "invalid: gh returned an unexpected pull request shape",
        "url removed": "invalid: gh returned an unexpected pull request shape",
      }
    `);
  });

  test('malformed bodies, values and bounds of the view', async () => {
    const baseline = await baselineOf(viewCase(viewBase));
    const cases: (readonly [string, PullRequestScenario])[] = [
      ...MALFORMED_BODIES.map(([name, stdout]) => [name, { view: { stdout } }] as const),
      ...(['OPEN', 'MERGED', 'CLOSED', 'open', 'DRAFT'] as const).map(
        (state) => [`state ${state}`, viewCase({ ...viewBase, state })] as const,
      ),
      ...(['MERGEABLE', 'CONFLICTING', 'UNKNOWN', 'mergeable'] as const).map(
        (mergeable) => [`mergeable ${mergeable}`, viewCase({ ...viewBase, mergeable })] as const,
      ),
      ['mergeStateStatus empty', viewCase({ ...viewBase, mergeStateStatus: '' })],
      ['mergedAt valid', viewCase({ ...viewBase, mergedAt: '2026-10-21T19:00:00Z' })],
      ['mergedAt invalid', viewCase({ ...viewBase, mergedAt: 'later' })],
      ['updatedAt epoch milliseconds', viewCase({ ...viewBase, updatedAt: 1_792_000_000_000 })],
      ['updatedAt one-element array', viewCase({ ...viewBase, updatedAt: ['2026-10-21T18:30:00Z'] })],
      ['updatedAt invalid', viewCase({ ...viewBase, updatedAt: 'later' })],
      ['createdAt and closedAt invalid', viewCase({ ...viewBase, closedAt: 'later', createdAt: 'soon' })],
      ['closedAt valid', viewCase({ ...viewBase, closedAt: '2026-10-21T19:30:00Z', state: 'CLOSED' })],
      [
        'mergedAt not stringable and state invalid',
        viewCase({ ...viewBase, mergedAt: { toString: 1 }, state: 'DRAFT' }),
      ],
      [
        'updatedAt not stringable and url invalid',
        viewCase({ ...viewBase, updatedAt: { toString: 1 }, url: 'https://github.com/other/project/pull/66' }),
      ],
      ['title at 256', viewCase({ ...viewBase, title: padded('t', 256) })],
      ['title at 257', viewCase({ ...viewBase, title: padded('t', 257) })],
      ['headRefName at 257', viewCase({ ...viewBase, headRefName: padded('h', 257) })],
      ['baseRefName at 257', viewCase({ ...viewBase, baseRefName: padded('b', 257) })],
      ['reviewDecision at 257', viewCase({ ...viewBase, reviewDecision: padded('r', 257) })],
      ['mergeStateStatus at 257', viewCase({ ...viewBase, mergeStateStatus: padded('m', 257) })],
      ['url at 4096', viewCase({ ...viewBase, url: padded(`${viewBase.url}?`, 4096) })],
      ['url at 4097', viewCase({ ...viewBase, url: padded(`${viewBase.url}?`, 4097) })],
      ['url other host', viewCase({ ...viewBase, url: 'https://example.invalid/fixture/project/pull/66' })],
      ['url plain http', viewCase({ ...viewBase, url: 'http://github.com/fixture/project/pull/66' })],
      ['url other number', viewCase({ ...viewBase, url: 'https://github.com/fixture/project/pull/67' })],
      ['url other repository', viewCase({ ...viewBase, url: 'https://github.com/other/project/pull/66' })],
      ['url issues path', viewCase({ ...viewBase, url: 'https://github.com/fixture/project/issues/66' })],
      ['url extra segment', viewCase({ ...viewBase, url: 'https://github.com/fixture/project/pull/66/files' })],
      ['url repository case differs', viewCase({ ...viewBase, url: 'https://github.com/Fixture/Project/pull/66' })],
      ['url not a URL', viewCase({ ...viewBase, url: 'github.com/fixture/project/pull/66' })],
      ['checks empty', viewCase({ ...viewBase, statusCheckRollup: [] })],
      ['checks failure', viewCase({ ...viewBase, statusCheckRollup: [{ state: 'FAILURE' }, { state: 'PENDING' }] })],
      [
        'checks pending',
        viewCase({ ...viewBase, statusCheckRollup: [{ status: 'IN_PROGRESS' }, { state: 'SUCCESS' }] }),
      ],
      ['checks unrecognized', viewCase({ ...viewBase, statusCheckRollup: [{ state: 'STALE' }] })],
      ['checks non-record item', viewCase({ ...viewBase, statusCheckRollup: [7] })],
      [
        'checks 200 items',
        viewCase({ ...viewBase, statusCheckRollup: Array.from({ length: 200 }, () => ({ state: 'SUCCESS' })) }),
      ],
      ['view exits 0 with a JSON error body', { view: { stdout: '{"message":"Not Found"}' } }],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, scenario] of cases) {
      outcomes[name] = summarize(baseline, await observeOne(scenario));
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "JSON array": "invalid: gh returned an unexpected pull request shape",
        "JSON null": "invalid: gh returned an unexpected pull request shape",
        "JSON number": "invalid: gh returned an unexpected pull request shape",
        "JSON object": "invalid: gh returned an unexpected pull request shape",
        "JSON string": "invalid: gh returned an unexpected pull request shape",
        "baseRefName at 257": "baseRef=<256 characters starting "bxxxxxxxxxxxxxxxxxxxxxxx">",
        "checks 200 items": "same as baseline",
        "checks empty": "checksRollup="unknown"",
        "checks failure": "checksRollup="failure"",
        "checks non-record item": "checksRollup="unknown"",
        "checks pending": "checksRollup="pending"",
        "checks unrecognized": "checksRollup="unknown"",
        "closedAt valid": "closedAt="2026-10-21T19:30:00.000Z" state="CLOSED" unresolvedReviewThreads=null",
        "createdAt and closedAt invalid": "createdAt=null outcomeMessage="Invalid lifecycle dates: createdAt, closedAt"",
        "empty output": "invalid: gh returned an unexpected pull request shape",
        "headRefName at 257": "headRef=<256 characters starting "hxxxxxxxxxxxxxxxxxxxxxxx">",
        "mergeStateStatus at 257": "mergeStateStatus=<256 characters starting "mxxxxxxxxxxxxxxxxxxxxxxx">",
        "mergeStateStatus empty": "mergeStateStatus=""",
        "mergeable CONFLICTING": "mergeable="CONFLICTING"",
        "mergeable MERGEABLE": "same as baseline",
        "mergeable UNKNOWN": "mergeable="UNKNOWN"",
        "mergeable mergeable": "invalid: gh returned an unexpected pull request shape",
        "mergedAt invalid": "invalid: gh returned an unexpected pull request shape",
        "mergedAt not stringable and state invalid": "invalid: gh returned an unexpected pull request shape",
        "mergedAt valid": "mergedAt="2026-10-21T19:00:00.000Z"",
        "not JSON": "invalid: gh returned an unexpected pull request shape",
        "reviewDecision at 257": "reviewDecision=<256 characters starting "rxxxxxxxxxxxxxxxxxxxxxxx">",
        "state CLOSED": "state="CLOSED" unresolvedReviewThreads=null",
        "state DRAFT": "invalid: gh returned an unexpected pull request shape",
        "state MERGED": "state="MERGED" unresolvedReviewThreads=null",
        "state OPEN": "same as baseline",
        "state open": "invalid: gh returned an unexpected pull request shape",
        "title at 256": "title=<256 characters starting "txxxxxxxxxxxxxxxxxxxxxxx">",
        "title at 257": "title=<256 characters starting "txxxxxxxxxxxxxxxxxxxxxxx">",
        "truncated JSON": "invalid: gh returned an unexpected pull request shape",
        "updatedAt epoch milliseconds": "updatedAt="2026-10-14T17:46:40.000Z"",
        "updatedAt invalid": "invalid: gh returned an unexpected pull request shape",
        "updatedAt not stringable and url invalid": "invalid: gh returned an unexpected pull request shape",
        "updatedAt one-element array": "same as baseline",
        "url at 4096": "url=<4096 characters starting "https://github.com/fixtu">",
        "url at 4097": "invalid: gh returned an unexpected pull request shape",
        "url extra segment": "invalid: gh returned an unexpected pull request shape",
        "url issues path": "invalid: gh returned an unexpected pull request shape",
        "url not a URL": "invalid: gh returned an unexpected pull request shape",
        "url other host": "invalid: gh returned an unexpected pull request shape",
        "url other number": "invalid: gh returned an unexpected pull request shape",
        "url other repository": "invalid: gh returned an unexpected pull request shape",
        "url plain http": "invalid: gh returned an unexpected pull request shape",
        "url repository case differs": "url="https://github.com/Fixture/Project/pull/66"",
        "view exits 0 with a JSON error body": "invalid: gh returned an unexpected pull request shape",
        "whitespace only": "invalid: gh returned an unexpected pull request shape",
      }
    `);
  });

  test('no JSON value at any position of the view makes the parser die', async () => {
    const sweep = await hostileSweep(viewBase, async (body) => {
      const result = await observeOne(viewCase(body));
      return typeof result === 'string' ? result : null;
    });
    expect(sweep.failures).toEqual([]);
    expect(sweep.substitutions).toBe(167);
  });

  test('a timestamp nested in arrays reads as its joined text, as the hand parser read it', async () => {
    const baseline = await baselineOf(viewCase(viewBase));
    const at = '2026-10-21T19:00:00Z';
    const cases: (readonly [string, unknown])[] = [
      ['updatedAt nested twice', { ...viewBase, updatedAt: nestedIn(viewBase.updatedAt, 2) }],
      ['updatedAt nested 1000 deep', { ...viewBase, updatedAt: nestedIn(viewBase.updatedAt, 1000) }],
      ['updatedAt nested 5000 deep', { ...viewBase, updatedAt: nestedIn(viewBase.updatedAt, 5000) }],
      ['updatedAt nested epoch milliseconds', { ...viewBase, updatedAt: nestedIn(1_792_000_000_000, 2) }],
      ['updatedAt nested beside null', { ...viewBase, updatedAt: [['Oct 21 2026'], null] }],
      ['updatedAt nested beside an empty list', { ...viewBase, updatedAt: [['Oct 21 2026'], []] }],
      ['updatedAt nested beside true', { ...viewBase, updatedAt: [['Oct 21 2026'], true] }],
      ['updatedAt nested beside an object', { ...viewBase, updatedAt: [['Oct 21 2026'], {}] }],
      ['updatedAt nested two timestamps', { ...viewBase, updatedAt: [[viewBase.updatedAt], [at]] }],
      ['mergedAt nested twice', { ...viewBase, mergedAt: nestedIn(at, 2), state: 'MERGED' }],
      ['createdAt nested twice', { ...viewBase, createdAt: nestedIn(at, 2) }],
      ['closedAt nested twice', { ...viewBase, closedAt: nestedIn(at, 2), state: 'CLOSED' }],
      [
        'createdAt nested 5000 deep (3dae8e5d: dropped with the warning, its catch hid a RangeError)',
        { ...viewBase, createdAt: nestedIn(at, 5000) },
      ],
      [
        'closedAt nested 5000 deep (3dae8e5d: dropped with the warning, its catch hid a RangeError)',
        { ...viewBase, closedAt: nestedIn(at, 5000), state: 'CLOSED' },
      ],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, body] of cases) {
      outcomes[name] = summarize(baseline, await observeOne(viewCase(body)));
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "closedAt nested 5000 deep (3dae8e5d: dropped with the warning, its catch hid a RangeError)": "closedAt="2026-10-21T19:00:00.000Z" state="CLOSED" unresolvedReviewThreads=null",
        "closedAt nested twice": "closedAt="2026-10-21T19:00:00.000Z" state="CLOSED" unresolvedReviewThreads=null",
        "createdAt nested 5000 deep (3dae8e5d: dropped with the warning, its catch hid a RangeError)": "createdAt="2026-10-21T19:00:00.000Z"",
        "createdAt nested twice": "createdAt="2026-10-21T19:00:00.000Z"",
        "mergedAt nested twice": "mergedAt="2026-10-21T19:00:00.000Z" state="MERGED" unresolvedReviewThreads=null",
        "updatedAt nested 1000 deep": "same as baseline",
        "updatedAt nested 5000 deep": "same as baseline",
        "updatedAt nested beside an empty list": "updatedAt="2026-10-21T00:00:00.000Z"",
        "updatedAt nested beside an object": "invalid: gh returned an unexpected pull request shape",
        "updatedAt nested beside null": "updatedAt="2026-10-21T00:00:00.000Z"",
        "updatedAt nested beside true": "invalid: gh returned an unexpected pull request shape",
        "updatedAt nested epoch milliseconds": "invalid: gh returned an unexpected pull request shape",
        "updatedAt nested twice": "same as baseline",
        "updatedAt nested two timestamps": "invalid: gh returned an unexpected pull request shape",
      }
    `);
  });

  test('a timestamp list holding an object is refused, where 3dae8e5d read its String form', async () => {
    const baseline = await baselineOf(viewCase(viewBase));
    const at = '2026-10-21T19:00:00Z';
    // Each name gives the outcome 3dae8e5d recorded; the cases named "… at 3dae8e5d too" are unchanged.
    const cases: (readonly [string, unknown])[] = [
      [
        'updatedAt object in a date comment (3dae8e5d: same as baseline)',
        { ...viewBase, updatedAt: objectInDateComment(viewBase.updatedAt) },
      ],
      [
        'updatedAt object in a date comment, lists in a list (3dae8e5d: same as baseline)',
        {
          ...viewBase,
          updatedAt: [[`${new Date(viewBase.updatedAt).toUTCString()} (`], [{}], [')']],
        },
      ],
      [
        'updatedAt toString 0 in a date comment (3dae8e5d: died TypeError)',
        { ...viewBase, updatedAt: [`${new Date(viewBase.updatedAt).toUTCString()} (`, { toString: 0 }, ')'] },
      ],
      [
        'updatedAt object before the date (3dae8e5d: same as baseline)',
        { ...viewBase, updatedAt: [{}, ` ${new Date(viewBase.updatedAt).toUTCString()}`] },
      ],
      [
        'updatedAt object after ISO text (refused at 3dae8e5d too)',
        { ...viewBase, updatedAt: [viewBase.updatedAt, {}] },
      ],
      [
        'mergedAt object in a date comment (3dae8e5d: mergedAt read as the date)',
        { ...viewBase, mergedAt: objectInDateComment(at), state: 'MERGED' },
      ],
      [
        'mergedAt toString 0 in a date comment (3dae8e5d: died TypeError)',
        { ...viewBase, mergedAt: [`${new Date(at).toUTCString()} (`, { toString: 0 }, ')'], state: 'MERGED' },
      ],
      [
        'mergedAt object after ISO text (refused at 3dae8e5d too)',
        { ...viewBase, mergedAt: [at, {}], state: 'MERGED' },
      ],
      [
        'createdAt object in a date comment (3dae8e5d: createdAt read as the date)',
        { ...viewBase, createdAt: objectInDateComment(at) },
      ],
      [
        'createdAt object after ISO text (dropped with the warning at 3dae8e5d too)',
        { ...viewBase, createdAt: [at, {}] },
      ],
      [
        'closedAt object in a date comment (3dae8e5d: closedAt read as the date)',
        { ...viewBase, closedAt: objectInDateComment(at), state: 'CLOSED' },
      ],
      [
        'closedAt object after ISO text (dropped with the warning at 3dae8e5d too)',
        { ...viewBase, closedAt: [at, {}], state: 'CLOSED' },
      ],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, body] of cases) {
      outcomes[name] = summarize(baseline, await observeOne(viewCase(body)));
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "closedAt object after ISO text (dropped with the warning at 3dae8e5d too)": "outcomeMessage="Invalid lifecycle dates: closedAt" state="CLOSED" unresolvedReviewThreads=null",
        "closedAt object in a date comment (3dae8e5d: closedAt read as the date)": "outcomeMessage="Invalid lifecycle dates: closedAt" state="CLOSED" unresolvedReviewThreads=null",
        "createdAt object after ISO text (dropped with the warning at 3dae8e5d too)": "createdAt=null outcomeMessage="Invalid lifecycle dates: createdAt"",
        "createdAt object in a date comment (3dae8e5d: createdAt read as the date)": "createdAt=null outcomeMessage="Invalid lifecycle dates: createdAt"",
        "mergedAt object after ISO text (refused at 3dae8e5d too)": "invalid: gh returned an unexpected pull request shape",
        "mergedAt object in a date comment (3dae8e5d: mergedAt read as the date)": "invalid: gh returned an unexpected pull request shape",
        "mergedAt toString 0 in a date comment (3dae8e5d: died TypeError)": "invalid: gh returned an unexpected pull request shape",
        "updatedAt object after ISO text (refused at 3dae8e5d too)": "invalid: gh returned an unexpected pull request shape",
        "updatedAt object before the date (3dae8e5d: same as baseline)": "invalid: gh returned an unexpected pull request shape",
        "updatedAt object in a date comment (3dae8e5d: same as baseline)": "invalid: gh returned an unexpected pull request shape",
        "updatedAt object in a date comment, lists in a list (3dae8e5d: same as baseline)": "invalid: gh returned an unexpected pull request shape",
        "updatedAt toString 0 in a date comment (3dae8e5d: died TypeError)": "invalid: gh returned an unexpected pull request shape",
      }
    `);
  });
});

describe('gh api graphql pull request detail (parsePullRequestDetail)', () => {
  const view = { stdout: JSON.stringify(viewBase) };
  const detailCase = (body: unknown): PullRequestScenario => ({ detail: { stdout: JSON.stringify(body) }, view });

  test('the well-formed detail gives threads and history', async () => {
    const baseline = await baselineOf(detailCase(detailBase));
    expect({
      history: baseline.history,
      outcomeMessage: baseline.outcomeMessage,
      unresolvedReviewThreads: baseline.unresolvedReviewThreads,
    }).toMatchInlineSnapshot(`
      {
        "history": {
          "complete": true,
          "items": [
            {
              "actor": "author-a",
              "at": "2026-10-21T09:00:00.000Z",
              "kind": "ready-for-review",
            },
            {
              "actor": "reviewer-a",
              "at": "2026-10-21T10:00:00.000Z",
              "kind": "approved",
            },
          ],
        },
        "outcomeMessage": null,
        "unresolvedReviewThreads": 1,
      }
    `);
  });

  test('single mutations of the detail', async () => {
    const baseline = await baselineOf(detailCase(detailBase));
    const outcomes: Record<string, string> = {};
    for (const [name, body] of singleMutations(detailBase)) {
      outcomes[name] = summarize(baseline, await observeOne(detailCase(body)));
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "(root) + unknown key": "same as baseline",
        "data + unknown key": "same as baseline",
        "data = \\"\\"": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data = \\"x\\"": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data = 7": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data = []": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data = null": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data = true": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data = {toString:1}": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data = {}": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data removed": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository + unknown key": "same as baseline",
        "data.repository = \\"\\"": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository = \\"x\\"": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository = 7": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository = []": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository = null": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository = true": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository = {toString:1}": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository = {}": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository removed": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository.pullRequest + unknown key": "same as baseline",
        "data.repository.pullRequest = \\"\\"": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository.pullRequest = \\"x\\"": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository.pullRequest = 7": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository.pullRequest = []": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository.pullRequest = null": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository.pullRequest = true": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository.pullRequest = {toString:1}": "history=absent outcomeMessage="Review threads unavailable: invalid review thread connection; Status history unavailable: invalid review connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest = {}": "history=absent outcomeMessage="Review threads unavailable: invalid review thread connection; Status history unavailable: invalid review connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest removed": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads + unknown key": "same as baseline",
        "data.repository.pullRequest.reviewThreads = \\"\\"": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads = \\"x\\"": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads = 7": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads = []": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads = null": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads = true": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads = {toString:1}": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads = {}": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads removed": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes = \\"\\"": "outcomeMessage="Review threads unavailable: incomplete review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes = \\"x\\"": "outcomeMessage="Review threads unavailable: incomplete review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes = 7": "outcomeMessage="Review threads unavailable: incomplete review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes = []": "outcomeMessage="Review threads unavailable: incomplete review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes = null": "outcomeMessage="Review threads unavailable: incomplete review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes = true": "outcomeMessage="Review threads unavailable: incomplete review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes = {toString:1}": "outcomeMessage="Review threads unavailable: incomplete review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes = {}": "outcomeMessage="Review threads unavailable: incomplete review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes removed": "outcomeMessage="Review threads unavailable: incomplete review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0 + unknown key": "same as baseline",
        "data.repository.pullRequest.reviewThreads.nodes.0 = \\"\\"": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0 = \\"x\\"": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0 = 7": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0 = []": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0 = null": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0 = true": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0 = {toString:1}": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0 = {}": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0.isResolved = \\"\\"": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0.isResolved = \\"x\\"": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0.isResolved = 7": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0.isResolved = []": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0.isResolved = null": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0.isResolved = true": "unresolvedReviewThreads=0",
        "data.repository.pullRequest.reviewThreads.nodes.0.isResolved = {toString:1}": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0.isResolved = {}": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.0.isResolved removed": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1 + unknown key": "same as baseline",
        "data.repository.pullRequest.reviewThreads.nodes.1 = \\"\\"": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1 = \\"x\\"": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1 = 7": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1 = []": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1 = null": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1 = true": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1 = {toString:1}": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1 = {}": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1.isResolved = \\"\\"": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1.isResolved = \\"x\\"": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1.isResolved = 7": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1.isResolved = []": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1.isResolved = null": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1.isResolved = true": "same as baseline",
        "data.repository.pullRequest.reviewThreads.nodes.1.isResolved = {toString:1}": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1.isResolved = {}": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.nodes.1.isResolved removed": "outcomeMessage="Review threads unavailable: invalid review thread node" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.totalCount = \\"\\"": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.totalCount = \\"x\\"": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.totalCount = 7": "outcomeMessage="Review threads unavailable: incomplete review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.totalCount = []": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.totalCount = null": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.totalCount = true": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.totalCount = {toString:1}": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.totalCount = {}": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviewThreads.totalCount removed": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "data.repository.pullRequest.reviews + unknown key": "same as baseline",
        "data.repository.pullRequest.reviews = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews = 7": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews = []": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews = null": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews = true": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews = {}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews removed": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes = 7": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes = []": "history={"complete":false,"items":[{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"}]}",
        "data.repository.pullRequest.reviews.nodes = null": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes = true": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes = {}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes removed": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0 + unknown key": "same as baseline",
        "data.repository.pullRequest.reviews.nodes.0 = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0 = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0 = 7": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0 = []": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0 = null": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0 = true": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0 = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0 = {}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author + unknown key": "same as baseline",
        "data.repository.pullRequest.reviews.nodes.0.author = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author = 7": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author = []": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author = null": "history={"complete":true,"items":[{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"},{"actor":null,"at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "data.repository.pullRequest.reviews.nodes.0.author = true": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author = {}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author removed": "history={"complete":true,"items":[{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"},{"actor":null,"at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "data.repository.pullRequest.reviews.nodes.0.author.login = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author.login = \\"x\\"": "history={"complete":true,"items":[{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"},{"actor":"x","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "data.repository.pullRequest.reviews.nodes.0.author.login = 7": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author.login = []": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author.login = null": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author.login = true": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author.login = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author.login = {}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.author.login removed": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.state = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.state = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.state = 7": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.state = []": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.state = null": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.state = true": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.state = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.state = {}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.state removed": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.submittedAt = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.submittedAt = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.submittedAt = 7": "history={"complete":true,"items":[{"actor":"reviewer-a","at":"1970-01-01T00:00:00.007Z","kind":"approved"},{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"}]}",
        "data.repository.pullRequest.reviews.nodes.0.submittedAt = []": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.submittedAt = null": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.submittedAt = true": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.submittedAt = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.submittedAt = {}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.nodes.0.submittedAt removed": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.totalCount = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.totalCount = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.totalCount = 7": "history={"complete":false,"items":[{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"},{"actor":"reviewer-a","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "data.repository.pullRequest.reviews.totalCount = []": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.totalCount = null": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.totalCount = true": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.totalCount = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.totalCount = {}": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.reviews.totalCount removed": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "data.repository.pullRequest.timelineItems + unknown key": "same as baseline",
        "data.repository.pullRequest.timelineItems = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems = 7": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems = []": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems = null": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems = true": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems = {}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems removed": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes = 7": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes = []": "history={"complete":false,"items":[{"actor":"reviewer-a","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "data.repository.pullRequest.timelineItems.nodes = null": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes = true": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes = {}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes removed": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0 + unknown key": "same as baseline",
        "data.repository.pullRequest.timelineItems.nodes.0 = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0 = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0 = 7": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0 = []": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0 = null": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0 = true": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0 = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0 = {}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.__typename = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.__typename = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.__typename = 7": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.__typename = []": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.__typename = null": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.__typename = true": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.__typename = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.__typename = {}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.__typename removed": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor + unknown key": "same as baseline",
        "data.repository.pullRequest.timelineItems.nodes.0.actor = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor = 7": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor = []": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor = null": "history={"complete":true,"items":[{"actor":null,"at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"},{"actor":"reviewer-a","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "data.repository.pullRequest.timelineItems.nodes.0.actor = true": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor = {}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor removed": "history={"complete":true,"items":[{"actor":null,"at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"},{"actor":"reviewer-a","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "data.repository.pullRequest.timelineItems.nodes.0.actor.login = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor.login = \\"x\\"": "history={"complete":true,"items":[{"actor":"x","at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"},{"actor":"reviewer-a","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "data.repository.pullRequest.timelineItems.nodes.0.actor.login = 7": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor.login = []": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor.login = null": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor.login = true": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor.login = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor.login = {}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.actor.login removed": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.createdAt = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.createdAt = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.createdAt = 7": "history={"complete":true,"items":[{"actor":"author-a","at":"1970-01-01T00:00:00.007Z","kind":"ready-for-review"},{"actor":"reviewer-a","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "data.repository.pullRequest.timelineItems.nodes.0.createdAt = []": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.createdAt = null": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.createdAt = true": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.createdAt = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.createdAt = {}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.nodes.0.createdAt removed": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.totalCount = \\"\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.totalCount = \\"x\\"": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.totalCount = 7": "history={"complete":false,"items":[{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"},{"actor":"reviewer-a","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "data.repository.pullRequest.timelineItems.totalCount = []": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.totalCount = null": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.totalCount = true": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.totalCount = {toString:1}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.totalCount = {}": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "data.repository.pullRequest.timelineItems.totalCount removed": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
      }
    `);
  });

  test('malformed bodies, exits, values and bounds of the detail', async () => {
    const baseline = await baselineOf(detailCase(detailBase));
    const pullRequest = detailBase.data.repository.pullRequest;
    const withPullRequest = (patch: Record<string, unknown>) => ({
      data: { repository: { pullRequest: { ...pullRequest, ...patch } } },
    });
    const threads = (count: number, total = count) => ({
      reviewThreads: { nodes: Array.from({ length: count }, () => ({ isResolved: false })), totalCount: total },
    });
    const cases: (readonly [string, PullRequestScenario])[] = [
      ...MALFORMED_BODIES.map(([name, stdout]) => [name, { detail: { stdout }, view }] as const),
      ['graphql exits 1', { detail: { exitCode: 1, stdout: JSON.stringify(detailBase) }, view }],
      ['errors empty array', detailCase({ ...detailBase, errors: [] })],
      ['errors non-empty', detailCase({ ...detailBase, errors: [{ message: 'partial' }] })],
      ['errors not an array', detailCase({ ...detailBase, errors: 'x' })],
      ['errors null', detailCase({ ...detailBase, errors: null })],
      ['threads 100 of 100', detailCase(withPullRequest(threads(100)))],
      ['threads 101 of 101', detailCase(withPullRequest(threads(101)))],
      ['threads 1 of 2', detailCase(withPullRequest(threads(1, 2)))],
      ['threads 0 of 0', detailCase(withPullRequest(threads(0)))],
      ['threads 2 of 1', detailCase(withPullRequest(threads(2, 1)))],
      ['threads total negative', detailCase(withPullRequest(threads(0, -1)))],
      ['threads total fractional', detailCase(withPullRequest(threads(0, 0.5)))],
      [
        'threads total largest safe integer',
        detailCase(withPullRequest({ reviewThreads: { nodes: [], totalCount: Number.MAX_SAFE_INTEGER } })),
      ],
      ['threads total unsafe', detailCase(withPullRequest({ reviewThreads: { nodes: [], totalCount: 2 ** 53 } }))],
      ['reviews nodes over total', detailCase(withPullRequest({ reviews: { ...pullRequest.reviews, totalCount: 0 } }))],
      ['reviews under total', detailCase(withPullRequest({ reviews: { ...pullRequest.reviews, totalCount: 5 } }))],
      ['reviews 0 of 0', detailCase(withPullRequest({ reviews: { nodes: [], totalCount: 0 } }))],
      [
        'reviews total fractional',
        detailCase(withPullRequest({ reviews: { ...pullRequest.reviews, totalCount: 1.5 } })),
      ],
      ['reviews total as text', detailCase(withPullRequest({ reviews: { ...pullRequest.reviews, totalCount: '1' } }))],
      // Its length cannot become a number, so only the array check refuses it before the count is compared.
      [
        'reviews nodes an object with an unreadable length',
        detailCase(withPullRequest({ reviews: { nodes: { length: { toString: 0 } }, totalCount: 0 } })),
      ],
      [
        'review commented',
        detailCase(
          withPullRequest({
            reviews: { nodes: [{ ...pullRequest.reviews.nodes[0], state: 'COMMENTED' }], totalCount: 1 },
          }),
        ),
      ],
      [
        'review author null',
        detailCase(
          withPullRequest({ reviews: { nodes: [{ ...pullRequest.reviews.nodes[0], author: null }], totalCount: 1 } }),
        ),
      ],
      [
        'review author login empty',
        detailCase(
          withPullRequest({
            reviews: { nodes: [{ ...pullRequest.reviews.nodes[0], author: { login: '' } }], totalCount: 1 },
          }),
        ),
      ],
      [
        'review author login at 257',
        detailCase(
          withPullRequest({
            reviews: {
              nodes: [{ ...pullRequest.reviews.nodes[0], author: { login: padded('a', 257) } }],
              totalCount: 1,
            },
          }),
        ),
      ],
      [
        'review submittedAt invalid',
        detailCase(
          withPullRequest({
            reviews: { nodes: [{ ...pullRequest.reviews.nodes[0], submittedAt: 'later' }], totalCount: 1 },
          }),
        ),
      ],
      ...(['ConvertToDraftEvent', 'ClosedEvent', 'ReopenedEvent', 'IssueComment', 'toString'] as const).map(
        (typename) =>
          [
            `timeline ${typename}`,
            detailCase(
              withPullRequest({
                timelineItems: {
                  nodes: [{ ...pullRequest.timelineItems.nodes[0], __typename: typename }],
                  totalCount: 1,
                },
              }),
            ),
          ] as const,
      ),
      [
        'timeline actor null',
        detailCase(
          withPullRequest({
            timelineItems: { nodes: [{ ...pullRequest.timelineItems.nodes[0], actor: null }], totalCount: 1 },
          }),
        ),
      ],
      [
        'history sorted by instant then kind',
        detailCase(
          withPullRequest({
            reviews: {
              nodes: [
                { author: { login: 'b' }, state: 'CHANGES_REQUESTED', submittedAt: '2026-10-21T08:00:00Z' },
                { author: { login: 'c' }, state: 'APPROVED', submittedAt: '2026-10-21T08:00:00Z' },
              ],
              totalCount: 2,
            },
          }),
        ),
      ],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, scenario] of cases) {
      outcomes[name] = summarize(baseline, await observeOne(scenario));
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "JSON array": "history=absent outcomeMessage="Review threads unavailable: GraphQL response contains errors; Status history unavailable: GraphQL response contains errors" unresolvedReviewThreads=null",
        "JSON null": "history=absent outcomeMessage="Review threads unavailable: GraphQL response contains errors; Status history unavailable: GraphQL response contains errors" unresolvedReviewThreads=null",
        "JSON number": "history=absent outcomeMessage="Review threads unavailable: GraphQL response contains errors; Status history unavailable: GraphQL response contains errors" unresolvedReviewThreads=null",
        "JSON object": "history=absent outcomeMessage="Review threads unavailable: invalid pull request node; Status history unavailable: invalid pull request node" unresolvedReviewThreads=null",
        "JSON string": "history=absent outcomeMessage="Review threads unavailable: GraphQL response contains errors; Status history unavailable: GraphQL response contains errors" unresolvedReviewThreads=null",
        "empty output": "history=absent outcomeMessage="Review threads unavailable: invalid GraphQL response; Status history unavailable: invalid GraphQL response" unresolvedReviewThreads=null",
        "errors empty array": "same as baseline",
        "errors non-empty": "history=absent outcomeMessage="Review threads unavailable: GraphQL response contains errors; Status history unavailable: GraphQL response contains errors" unresolvedReviewThreads=null",
        "errors not an array": "history=absent outcomeMessage="Review threads unavailable: GraphQL response contains errors; Status history unavailable: GraphQL response contains errors" unresolvedReviewThreads=null",
        "errors null": "history=absent outcomeMessage="Review threads unavailable: GraphQL response contains errors; Status history unavailable: GraphQL response contains errors" unresolvedReviewThreads=null",
        "graphql exits 1": "history=absent outcomeMessage="Review threads unavailable: gh exited 1; Status history unavailable: gh exited 1" unresolvedReviewThreads=null",
        "history sorted by instant then kind": "history={"complete":true,"items":[{"actor":"c","at":"2026-10-21T08:00:00.000Z","kind":"approved"},{"actor":"b","at":"2026-10-21T08:00:00.000Z","kind":"changes-requested"},{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"}]}",
        "not JSON": "history=absent outcomeMessage="Review threads unavailable: invalid GraphQL response; Status history unavailable: invalid GraphQL response" unresolvedReviewThreads=null",
        "review author login at 257": "history={"complete":true,"items":[{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"},{"actor":"axxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "review author login empty": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "review author null": "history={"complete":true,"items":[{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"},{"actor":null,"at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "review commented": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "review submittedAt invalid": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "reviews 0 of 0": "history={"complete":true,"items":[{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"}]}",
        "reviews nodes an object with an unreadable length": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "reviews nodes over total": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "reviews total as text": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "reviews total fractional": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "reviews under total": "history={"complete":false,"items":[{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"},{"actor":"reviewer-a","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "threads 0 of 0": "unresolvedReviewThreads=0",
        "threads 1 of 2": "outcomeMessage="Review threads unavailable: incomplete review thread connection" unresolvedReviewThreads=null",
        "threads 100 of 100": "unresolvedReviewThreads=100",
        "threads 101 of 101": "outcomeMessage="Review threads unavailable: more than 100 threads; count is incomplete" unresolvedReviewThreads=null",
        "threads 2 of 1": "outcomeMessage="Review threads unavailable: incomplete review thread connection" unresolvedReviewThreads=null",
        "threads total fractional": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "threads total largest safe integer": "outcomeMessage="Review threads unavailable: more than 100 threads; count is incomplete" unresolvedReviewThreads=null",
        "threads total negative": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "threads total unsafe": "outcomeMessage="Review threads unavailable: invalid review thread connection" unresolvedReviewThreads=null",
        "timeline ClosedEvent": "history={"complete":true,"items":[{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"closed"},{"actor":"reviewer-a","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "timeline ConvertToDraftEvent": "history={"complete":true,"items":[{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"converted-to-draft"},{"actor":"reviewer-a","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "timeline IssueComment": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "timeline ReopenedEvent": "history={"complete":true,"items":[{"actor":"author-a","at":"2026-10-21T09:00:00.000Z","kind":"reopened"},{"actor":"reviewer-a","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "timeline actor null": "history={"complete":true,"items":[{"actor":null,"at":"2026-10-21T09:00:00.000Z","kind":"ready-for-review"},{"actor":"reviewer-a","at":"2026-10-21T10:00:00.000Z","kind":"approved"}]}",
        "timeline toString": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "truncated JSON": "history=absent outcomeMessage="Review threads unavailable: invalid GraphQL response; Status history unavailable: invalid GraphQL response" unresolvedReviewThreads=null",
        "whitespace only": "history=absent outcomeMessage="Review threads unavailable: invalid GraphQL response; Status history unavailable: invalid GraphQL response" unresolvedReviewThreads=null",
      }
    `);
  });

  // The detail read turns a defect into "gh runner failed", so that message counts as a failure here.
  test('no JSON value at any position of the detail makes the parser die', async () => {
    const sweep = await hostileSweep(detailBase, async (body) => {
      const result = await observeOne(detailCase(body));
      if (typeof result === 'string') {
        return result;
      }
      const message = String(result.outcomeMessage);
      return message.includes('gh runner failed') ? message : null;
    });
    expect(sweep.failures).toEqual([]);
    expect(sweep.substitutions).toBe(171);
  });

  test('a milestone date nested in arrays reads as its joined text, as the hand parser read it', async () => {
    const baseline = await baselineOf(detailCase(detailBase));
    const pullRequest = detailBase.data.repository.pullRequest;
    const withPullRequest = (changes: Record<string, unknown>): unknown => ({
      data: { repository: { pullRequest: { ...pullRequest, ...changes } } },
    });
    const review = pullRequest.reviews.nodes[0];
    const event = pullRequest.timelineItems.nodes[0];
    const withReviewAt = (submittedAt: unknown): unknown =>
      withPullRequest({ reviews: { ...pullRequest.reviews, nodes: [{ ...review, submittedAt }] } });
    const withEventAt = (createdAt: unknown): unknown =>
      withPullRequest({ timelineItems: { ...pullRequest.timelineItems, nodes: [{ ...event, createdAt }] } });
    const cases: (readonly [string, unknown])[] = [
      ['review submittedAt nested twice', withReviewAt(nestedIn(review?.submittedAt, 2))],
      ['timeline createdAt nested twice', withEventAt(nestedIn(event?.createdAt, 2))],
      ['timeline createdAt nested 5000 deep', withEventAt(nestedIn(event?.createdAt, 5000))],
      [
        'review submittedAt nested 5000 deep (3dae8e5d: history absent, its catch hid a RangeError)',
        withReviewAt(nestedIn(review?.submittedAt, 5000)),
      ],
      ['timeline createdAt nested beside an object', withEventAt([[event?.createdAt], {}])],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, body] of cases) {
      outcomes[name] = summarize(baseline, await observeOne(detailCase(body)));
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "review submittedAt nested 5000 deep (3dae8e5d: history absent, its catch hid a RangeError)": "same as baseline",
        "review submittedAt nested twice": "same as baseline",
        "timeline createdAt nested 5000 deep": "same as baseline",
        "timeline createdAt nested beside an object": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "timeline createdAt nested twice": "same as baseline",
      }
    `);
  });

  test('a milestone date list holding an object is refused, where 3dae8e5d read its String form', async () => {
    const baseline = await baselineOf(detailCase(detailBase));
    const pullRequest = detailBase.data.repository.pullRequest;
    const withPullRequest = (changes: Record<string, unknown>): unknown => ({
      data: { repository: { pullRequest: { ...pullRequest, ...changes } } },
    });
    const review = pullRequest.reviews.nodes[0];
    const event = pullRequest.timelineItems.nodes[0];
    const reviewAt = String(review?.submittedAt);
    const eventAt = String(event?.createdAt);
    const withReviewAt = (submittedAt: unknown): unknown =>
      withPullRequest({ reviews: { ...pullRequest.reviews, nodes: [{ ...review, submittedAt }] } });
    const withEventAt = (createdAt: unknown): unknown =>
      withPullRequest({ timelineItems: { ...pullRequest.timelineItems, nodes: [{ ...event, createdAt }] } });
    // Each name gives the outcome 3dae8e5d recorded; the cases named "… at 3dae8e5d too" are unchanged.
    const cases: (readonly [string, unknown])[] = [
      [
        'review submittedAt object in a date comment (3dae8e5d: same as baseline)',
        withReviewAt(objectInDateComment(reviewAt)),
      ],
      ['review submittedAt object after ISO text (refused at 3dae8e5d too)', withReviewAt([reviewAt, {}])],
      [
        'timeline createdAt object in a date comment (3dae8e5d: same as baseline)',
        withEventAt(objectInDateComment(eventAt)),
      ],
      ['timeline createdAt object after ISO text (refused at 3dae8e5d too)', withEventAt([eventAt, {}])],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, body] of cases) {
      outcomes[name] = summarize(baseline, await observeOne(detailCase(body)));
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "review submittedAt object after ISO text (refused at 3dae8e5d too)": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "review submittedAt object in a date comment (3dae8e5d: same as baseline)": "history=absent outcomeMessage="Status history unavailable: invalid review connection"",
        "timeline createdAt object after ISO text (refused at 3dae8e5d too)": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
        "timeline createdAt object in a date comment (3dae8e5d: same as baseline)": "history=absent outcomeMessage="Status history unavailable: invalid timeline connection"",
      }
    `);
  });

  test('a closed pull request records no thread count, whatever the detail says', async () => {
    const closed = { stdout: JSON.stringify({ ...viewBase, state: 'CLOSED' }) };
    const outcomes: Record<string, string> = {};
    for (const [name, body] of [
      ['well-formed', detailBase],
      [
        'threads invalid',
        { data: { repository: { pullRequest: { ...detailBase.data.repository.pullRequest, reviewThreads: 7 } } } },
      ],
    ] as const) {
      const result = await observeOne({ detail: { stdout: JSON.stringify(body) }, view: closed });
      outcomes[name] =
        typeof result === 'string'
          ? result
          : `threads=${JSON.stringify(result.unresolvedReviewThreads)} message=${JSON.stringify(result.outcomeMessage)}`;
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "threads invalid": "threads=null message=null",
        "well-formed": "threads=null message=null",
      }
    `);
  });
});

describe('gh api REST error body after a silent pr view failure (classifyRestError)', () => {
  test('error bodies and exits of the follow-up read', async () => {
    const silentView = { exitCode: 1, stdout: '' };
    const cases: (readonly [string, CliResponse])[] = [
      ...MALFORMED_BODIES.map(([name, stdout]) => [name, { exitCode: 1, stdout }] as const),
      ['status "404"', { exitCode: 1, stdout: '{"message":"Not Found","status":"404"}' }],
      ['status "401"', { exitCode: 1, stdout: '{"status":"401"}' }],
      ['status "403"', { exitCode: 1, stdout: '{"status":"403"}' }],
      ['status "500"', { exitCode: 1, stdout: '{"status":"500"}' }],
      ['status number 404', { exitCode: 1, stdout: '{"status":404}' }],
      ['status null', { exitCode: 1, stdout: '{"status":null}' }],
      ['status with unknown keys', { exitCode: 1, stdout: '{"status":"404","documentation_url":"x","extra":{}}' }],
      ['status nested only', { exitCode: 1, stdout: '{"error":{"status":"404"}}' }],
      ['JSON array body', { exitCode: 1, stdout: '[{"status":"404"}]' }],
      ['REST read succeeds', { exitCode: 0, stdout: '{"number":66}' }],
      ['REST read succeeds with an unreadable body', { exitCode: 0, stdout: 'not json' }],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, rest] of cases) {
      outcomes[name] = summarize({}, await observeOne({ rest, view: silentView }));
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "JSON array": "network: GitHub returned an error without an HTTP status",
        "JSON array body": "network: GitHub returned an error without an HTTP status",
        "JSON null": "network: GitHub returned an error without an HTTP status",
        "JSON number": "network: GitHub returned an error without an HTTP status",
        "JSON object": "network: GitHub returned an error without an HTTP status",
        "JSON string": "network: GitHub returned an error without an HTTP status",
        "REST read succeeds": "invalid: gh pr view failed although the REST read of the same pull request succeeded",
        "REST read succeeds with an unreadable body": "invalid: gh follow-up REST read returned an unreadable body",
        "empty output": "network: gh exited 1 without output (network failure or not found)",
        "not JSON": "invalid: gh follow-up REST read returned an unreadable body",
        "status \\"401\\"": "unauthenticated: GitHub rejected the credentials (HTTP 401)",
        "status \\"403\\"": "network: GitHub returned HTTP 403 (forbidden or rate limited)",
        "status \\"404\\"": "not-found: GitHub returned HTTP 404 (not found or not visible to this account)",
        "status \\"500\\"": "network: GitHub returned HTTP 500",
        "status nested only": "network: GitHub returned an error without an HTTP status",
        "status null": "network: GitHub returned an error without an HTTP status",
        "status number 404": "network: GitHub returned an error without an HTTP status",
        "status with unknown keys": "not-found: GitHub returned HTTP 404 (not found or not visible to this account)",
        "truncated JSON": "invalid: gh follow-up REST read returned an unreadable body",
        "whitespace only": "network: gh exited 1 without output (network failure or not found)",
      }
    `);
  });

  test('no JSON value at any position of an error body makes the classification die', async () => {
    const sweep = await hostileSweep({ message: 'Not Found', status: '404' }, async (body) => {
      const rest = { exitCode: 1, stdout: JSON.stringify(body) };
      const result = await observeOne({ rest, view: { exitCode: 1, stdout: '' } });
      return typeof result === 'string' ? result : null;
    });
    expect(sweep.failures).toEqual([]);
    expect(sweep.substitutions).toBe(20);
  });
});

describe('gh search prs --json (parsePullRequestSearch)', () => {
  const row = (number: number, repository = 'fixture/project') => ({
    isDraft: false,
    number,
    repository: { name: repository.split('/')[1], nameWithOwner: repository },
    title: `Fixture ${String(number)}`,
    updatedAt: '2026-10-21T18:30:00Z',
    url: `https://github.com/${repository}/pull/${String(number)}`,
  });
  const searchBase = [row(12), row(13, 'fixture/other')];

  const discover = async (author: CliResponse, limit?: number): Promise<string> => {
    const run = answeringRunner((args) => {
      if (args[0] === 'auth') {
        return TOKEN;
      }
      return args.includes('--author=@me') ? author : { stdout: '[]' };
    });
    const batch = await settle(discoverPullRequests({ run, ...(limit === undefined ? {} : { limit }) }));
    if (typeof batch === 'string') {
      return batch;
    }
    const links = batch.links.map((link) => `${link.repository}#${String(link.number)}`).join(',');
    return `${batch.outcome}${batch.outcomeMessage === null ? '' : `: ${batch.outcomeMessage}`} links=[${links}] truncated=${String(batch.truncated)}`;
  };

  test('single mutations of the search result', async () => {
    const outcomes: Record<string, string> = { baseline: await discover({ stdout: JSON.stringify(searchBase) }) };
    for (const [name, body] of singleMutations(searchBase)) {
      outcomes[name] = await discover({ stdout: JSON.stringify(body) });
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "0 + unknown key": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0 = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0 = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0 = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0 = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0 = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0 = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0 = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0 = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.isDraft = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.isDraft = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.isDraft = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.isDraft = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.isDraft = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.isDraft = true": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.isDraft = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.isDraft = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.isDraft removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.number = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.number = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.number = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.number = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.number = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.number = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.number = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.number = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.number removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository + unknown key": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.repository = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository.name = \\"\\"": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.repository.name = \\"x\\"": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.repository.name = 7": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.repository.name = []": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.repository.name = null": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.repository.name = true": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.repository.name = {toString:1}": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.repository.name = {}": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.repository.name removed": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.repository.nameWithOwner = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository.nameWithOwner = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository.nameWithOwner = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository.nameWithOwner = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository.nameWithOwner = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository.nameWithOwner = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository.nameWithOwner = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository.nameWithOwner = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.repository.nameWithOwner removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.title = \\"\\"": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.title = \\"x\\"": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.title = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.title = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.title = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.title = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.title = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.title = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.title removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.updatedAt = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.updatedAt = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.updatedAt = 7": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.updatedAt = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.updatedAt = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.updatedAt = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.updatedAt = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.updatedAt = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.updatedAt removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.url = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.url = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.url = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.url = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.url = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.url = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.url = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.url = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "0.url removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1 + unknown key": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1 = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1 = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1 = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1 = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1 = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1 = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1 = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1 = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.isDraft = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.isDraft = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.isDraft = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.isDraft = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.isDraft = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.isDraft = true": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.isDraft = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.isDraft = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.isDraft removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.number = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.number = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.number = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.number = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.number = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.number = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.number = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.number = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.number removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository + unknown key": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.repository = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository.name = \\"\\"": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.repository.name = \\"x\\"": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.repository.name = 7": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.repository.name = []": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.repository.name = null": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.repository.name = true": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.repository.name = {toString:1}": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.repository.name = {}": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.repository.name removed": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.repository.nameWithOwner = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository.nameWithOwner = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository.nameWithOwner = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository.nameWithOwner = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository.nameWithOwner = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository.nameWithOwner = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository.nameWithOwner = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository.nameWithOwner = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.repository.nameWithOwner removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.title = \\"\\"": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.title = \\"x\\"": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.title = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.title = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.title = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.title = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.title = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.title = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.title removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.updatedAt = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.updatedAt = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.updatedAt = 7": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.updatedAt = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.updatedAt = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.updatedAt = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.updatedAt = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.updatedAt = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.updatedAt removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.url = \\"\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.url = \\"x\\"": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.url = 7": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.url = []": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.url = null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.url = true": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.url = {toString:1}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.url = {}": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.url removed": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "baseline": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
      }
    `);
  });

  test('malformed bodies, values, error bodies and bounds of the search', async () => {
    const json = (body: unknown): CliResponse => ({ stdout: JSON.stringify(body) });
    const cases: (readonly [string, CliResponse, number?])[] = [
      ...MALFORMED_BODIES.map(([name, stdout]) => [name, { stdout }] as const),
      ['number zero', json([{ ...row(12), number: 0, url: 'https://github.com/fixture/project/pull/0' }])],
      // Each number case carries its own canonical URL, so only the number check can refuse it.
      ['number negative', json([row(-1)])],
      ['number fractional', json([row(1.5)])],
      ['number largest safe integer', json([row(Number.MAX_SAFE_INTEGER)])],
      ['number unsafe', json([row(2 ** 53)])],
      ['number as text', json([{ ...row(12), number: '12' }])],
      // Its URL names the pull request `undefined`, so only the required number can refuse it.
      [
        'number absent, url names undefined',
        json([{ ...row(12), number: undefined, url: 'https://github.com/fixture/project/pull/undefined' }]),
      ],
      // Its URL names the repository `undefined`, so only the required nameWithOwner can refuse it.
      [
        'nameWithOwner absent, url names undefined',
        json([{ ...row(12), repository: { name: 'project' }, url: 'https://github.com/undefined/pull/12' }]),
      ],
      ['nameWithOwner at 256', json([row(12, `fixture/${'p'.repeat(248)}`)])],
      ['nameWithOwner at 257', json([row(12, `fixture/${'p'.repeat(249)}`)])],
      ['nameWithOwner dotted owner', json([row(12, 'fix.ture/project')])],
      // Its URL names the same ownerless repository, so only the repository pattern can refuse it.
      ['nameWithOwner without owner', json([row(12, 'project')])],
      ['nameWithOwner empty name', json([row(12, 'fixture/')])],
      ['nameWithOwner one-character name', json([row(12, 'fixture/a')])],
      // Each part of the repository pattern, at its edges; the URL names the same repository.
      ['nameWithOwner empty owner', json([row(12, '/project')])],
      ['nameWithOwner one-character owner', json([row(12, 'a/project')])],
      ['nameWithOwner two-character owner', json([row(12, 'ab/project')])],
      ['nameWithOwner owner starting upper case', json([row(12, 'Fixture/project')])],
      ['nameWithOwner owner starting with a digit', json([row(12, '0fixture/project')])],
      ['nameWithOwner owner starting with a hyphen', json([row(12, '-fixture/project')])],
      ['nameWithOwner owner with upper case inside', json([row(12, 'fiXture/project')])],
      ['nameWithOwner owner with a digit inside', json([row(12, 'fix0ture/project')])],
      ['nameWithOwner owner with a hyphen inside', json([row(12, 'fix-ture/project')])],
      ['nameWithOwner owner ending upper case', json([row(12, 'fixturE/project')])],
      ['nameWithOwner owner ending with a digit', json([row(12, 'fixture0/project')])],
      ['nameWithOwner owner ending with a hyphen', json([row(12, 'fixture-/project')])],
      ['nameWithOwner dot instead of slash', json([row(12, 'fixture.project')])],
      ['nameWithOwner name with upper case', json([row(12, 'fixture/Project')])],
      ['nameWithOwner name with a digit', json([row(12, 'fixture/project2')])],
      ['nameWithOwner name with a dot', json([row(12, 'fixture/pro.ject')])],
      ['nameWithOwner name with an underscore', json([row(12, 'fixture/pro_ject')])],
      ['nameWithOwner name with a hyphen', json([row(12, 'fixture/pro-ject')])],
      ['nameWithOwner name with a slash', json([row(12, 'fixture/pro/ject')])],
      ['nameWithOwner name with a space', json([row(12, 'fixture/pro ject')])],
      ['url other host', json([{ ...row(12), url: 'https://example.invalid/fixture/project/pull/12' }])],
      ['url other number', json([{ ...row(12), url: 'https://github.com/fixture/project/pull/13' }])],
      ['url repository case differs', json([{ ...row(12), url: 'https://github.com/Fixture/project/pull/12' }])],
      ['updatedAt epoch milliseconds', json([{ ...row(12), updatedAt: 1_792_000_000_000 }])],
      ['updatedAt invalid', json([{ ...row(12), updatedAt: 'later' }])],
      ['updatedAt not stringable, url invalid', json([{ ...row(12), updatedAt: { toString: 1 }, url: 'x' }])],
      ['updatedAt not stringable, title invalid', json([{ ...row(12), title: 7, updatedAt: { toString: 1 } }])],
      // No url: only an optional url lets the timestamp be read first, as the hand parser read it.
      ['updatedAt not stringable, url absent', json([{ ...row(12), updatedAt: { toString: 1 }, url: undefined }])],
      [
        'first row invalid, second not stringable',
        json([
          { ...row(12), title: 7 },
          { ...row(13), updatedAt: { toString: 1 } },
        ]),
      ],
      ['duplicate rows', json([row(12), row(12)])],
      ['title empty, draft true', json([{ ...row(12), isDraft: true, title: '' }])],
      ['search exits 1 with status 404', { exitCode: 1, stdout: '{"status":404}' }],
      ['search exits 1 with status "401"', { exitCode: 1, stdout: '{"status":"401"}' }],
      ['search exits 1 with error.statusCode 404', { exitCode: 1, stdout: '{"error":{"statusCode":404}}' }],
      ['search exits 1 with an unreadable body', { exitCode: 1, stdout: 'not json' }],
      ['search exits 4', { exitCode: 4, stdout: '' }],
      ['limit 2, one row', json([row(12)]), 2],
      ['limit 2, two rows', json([row(12), row(13)]), 2],
      ['limit 2, three rows', json([row(12), row(13), row(14)]), 2],
      ['limit 50, fifty rows', json(Array.from({ length: 50 }, (_, index) => row(index + 1)))],
      ['limit 50, fifty-one rows', json(Array.from({ length: 51 }, (_, index) => row(index + 1)))],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, response, limit] of cases) {
      outcomes[name] = await discover(response, limit);
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "JSON array": "observed links=[] truncated=false",
        "JSON null": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "JSON number": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "JSON object": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "JSON string": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "duplicate rows": "observed links=[fixture/project#12] truncated=false",
        "empty output": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "first row invalid, second not stringable": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "limit 2, one row": "observed links=[fixture/project#12] truncated=false",
        "limit 2, three rows": "observed links=[fixture/project#12,fixture/project#13] truncated=true",
        "limit 2, two rows": "observed links=[fixture/project#12,fixture/project#13] truncated=true",
        "limit 50, fifty rows": "observed links=[fixture/project#1,fixture/project#2,fixture/project#3,fixture/project#4,fixture/project#5,fixture/project#6,fixture/project#7,fixture/project#8,fixture/project#9,fixture/project#10,fixture/project#11,fixture/project#12,fixture/project#13,fixture/project#14,fixture/project#15,fixture/project#16,fixture/project#17,fixture/project#18,fixture/project#19,fixture/project#20,fixture/project#21,fixture/project#22,fixture/project#23,fixture/project#24,fixture/project#25,fixture/project#26,fixture/project#27,fixture/project#28,fixture/project#29,fixture/project#30,fixture/project#31,fixture/project#32,fixture/project#33,fixture/project#34,fixture/project#35,fixture/project#36,fixture/project#37,fixture/project#38,fixture/project#39,fixture/project#40,fixture/project#41,fixture/project#42,fixture/project#43,fixture/project#44,fixture/project#45,fixture/project#46,fixture/project#47,fixture/project#48,fixture/project#49,fixture/project#50] truncated=true",
        "limit 50, fifty-one rows": "observed links=[fixture/project#1,fixture/project#2,fixture/project#3,fixture/project#4,fixture/project#5,fixture/project#6,fixture/project#7,fixture/project#8,fixture/project#9,fixture/project#10,fixture/project#11,fixture/project#12,fixture/project#13,fixture/project#14,fixture/project#15,fixture/project#16,fixture/project#17,fixture/project#18,fixture/project#19,fixture/project#20,fixture/project#21,fixture/project#22,fixture/project#23,fixture/project#24,fixture/project#25,fixture/project#26,fixture/project#27,fixture/project#28,fixture/project#29,fixture/project#30,fixture/project#31,fixture/project#32,fixture/project#33,fixture/project#34,fixture/project#35,fixture/project#36,fixture/project#37,fixture/project#38,fixture/project#39,fixture/project#40,fixture/project#41,fixture/project#42,fixture/project#43,fixture/project#44,fixture/project#45,fixture/project#46,fixture/project#47,fixture/project#48,fixture/project#49,fixture/project#50] truncated=true",
        "nameWithOwner absent, url names undefined": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "nameWithOwner at 256": "observed links=[fixture/pppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppp#12] truncated=false",
        "nameWithOwner at 257": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "nameWithOwner dot instead of slash": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "nameWithOwner dotted owner": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "nameWithOwner empty name": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "nameWithOwner empty owner": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "nameWithOwner name with a digit": "observed links=[fixture/project2#12] truncated=false",
        "nameWithOwner name with a dot": "observed links=[fixture/pro.ject#12] truncated=false",
        "nameWithOwner name with a hyphen": "observed links=[fixture/pro-ject#12] truncated=false",
        "nameWithOwner name with a slash": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "nameWithOwner name with a space": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "nameWithOwner name with an underscore": "observed links=[fixture/pro_ject#12] truncated=false",
        "nameWithOwner name with upper case": "observed links=[fixture/Project#12] truncated=false",
        "nameWithOwner one-character name": "observed links=[fixture/a#12] truncated=false",
        "nameWithOwner one-character owner": "observed links=[a/project#12] truncated=false",
        "nameWithOwner owner ending upper case": "observed links=[fixturE/project#12] truncated=false",
        "nameWithOwner owner ending with a digit": "observed links=[fixture0/project#12] truncated=false",
        "nameWithOwner owner ending with a hyphen": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "nameWithOwner owner starting upper case": "observed links=[Fixture/project#12] truncated=false",
        "nameWithOwner owner starting with a digit": "observed links=[0fixture/project#12] truncated=false",
        "nameWithOwner owner starting with a hyphen": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "nameWithOwner owner with a digit inside": "observed links=[fix0ture/project#12] truncated=false",
        "nameWithOwner owner with a hyphen inside": "observed links=[fix-ture/project#12] truncated=false",
        "nameWithOwner owner with upper case inside": "observed links=[fiXture/project#12] truncated=false",
        "nameWithOwner two-character owner": "observed links=[ab/project#12] truncated=false",
        "nameWithOwner without owner": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "not JSON": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "number absent, url names undefined": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "number as text": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "number fractional": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "number largest safe integer": "observed links=[fixture/project#9007199254740991] truncated=false",
        "number negative": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "number unsafe": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "number zero": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "search exits 1 with an unreadable body": "network: gh discovery network (exit 1) links=[] truncated=false",
        "search exits 1 with error.statusCode 404": "not-found: gh discovery not-found (exit 1) links=[] truncated=false",
        "search exits 1 with status \\"401\\"": "unauthenticated: gh discovery unauthenticated (exit 1) links=[] truncated=false",
        "search exits 1 with status 404": "not-found: gh discovery not-found (exit 1) links=[] truncated=false",
        "search exits 4": "unauthenticated: gh discovery unauthenticated (exit 4) links=[] truncated=false",
        "title empty, draft true": "observed links=[fixture/project#12] truncated=false",
        "truncated JSON": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "updatedAt epoch milliseconds": "observed links=[fixture/project#12] truncated=false",
        "updatedAt invalid": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "updatedAt not stringable, title invalid": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "updatedAt not stringable, url absent": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "updatedAt not stringable, url invalid": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "url other host": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "url other number": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "url repository case differs": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "whitespace only": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
      }
    `);
  });

  test('no JSON value at any position of the search result makes the parser die', async () => {
    const sweep = await hostileSweep(searchBase, async (body) => {
      const result = await discover({ stdout: JSON.stringify(body) });
      return result.startsWith('died:') ? result : null;
    });
    expect(sweep.failures).toEqual([]);
    expect(sweep.substitutions).toBe(126);
  });

  test('an updatedAt nested in arrays reads as its joined text, as the hand parser read it', async () => {
    const [first, second] = searchBase;
    const cases: (readonly [string, unknown])[] = [
      ['0.updatedAt nested twice', [{ ...first, updatedAt: nestedIn(first?.updatedAt, 2) }, second]],
      ['0.updatedAt nested 5000 deep', [{ ...first, updatedAt: nestedIn(first?.updatedAt, 5000) }, second]],
      ['1.updatedAt nested beside an object', [first, { ...second, updatedAt: [[second?.updatedAt], {}] }]],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, body] of cases) {
      outcomes[name] = await discover({ stdout: JSON.stringify(body) });
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "0.updatedAt nested 5000 deep": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "0.updatedAt nested twice": "observed links=[fixture/project#12,fixture/other#13] truncated=false",
        "1.updatedAt nested beside an object": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
      }
    `);
  });

  test('an updatedAt list holding an object is refused, where 3dae8e5d read its String form', async () => {
    const [first, second] = searchBase;
    const secondAt = String(second?.updatedAt);
    const withSecondAt = (updatedAt: unknown): unknown => [first, { ...second, updatedAt }];
    // Each name gives the outcome 3dae8e5d recorded; the cases named "… at 3dae8e5d too" are unchanged.
    const cases: (readonly [string, unknown])[] = [
      [
        '1.updatedAt object in a date comment (3dae8e5d: observed both links)',
        withSecondAt(objectInDateComment(secondAt)),
      ],
      [
        '1.updatedAt object in a date comment, lists in a list (3dae8e5d: observed both links)',
        withSecondAt([[`${new Date(secondAt).toUTCString()} (`], [{}], [')']]),
      ],
      [
        '1.updatedAt toString 0 in a date comment (3dae8e5d: died TypeError)',
        withSecondAt([`${new Date(secondAt).toUTCString()} (`, { toString: 0 }, ')']),
      ],
      [
        '1.updatedAt object before the date (3dae8e5d: observed both links)',
        withSecondAt([{}, ` ${new Date(secondAt).toUTCString()}`]),
      ],
      ['1.updatedAt object after ISO text (refused at 3dae8e5d too)', withSecondAt([secondAt, {}])],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, body] of cases) {
      outcomes[name] = await discover({ stdout: JSON.stringify(body) });
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "1.updatedAt object after ISO text (refused at 3dae8e5d too)": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.updatedAt object before the date (3dae8e5d: observed both links)": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.updatedAt object in a date comment (3dae8e5d: observed both links)": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.updatedAt object in a date comment, lists in a list (3dae8e5d: observed both links)": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
        "1.updatedAt toString 0 in a date comment (3dae8e5d: died TypeError)": "invalid: gh returned an unexpected pull request search shape links=[] truncated=false",
      }
    `);
  });

  test('an unexpected search shape yields one invalid batch and no further search', async () => {
    const searches: string[][] = [];
    const run = answeringRunner((args) => {
      if (args[0] === 'auth') {
        return TOKEN;
      }
      searches.push([...args]);
      return { stdout: '{}' };
    });
    const batch = await Effect.runPromise(discoverPullRequests({ run }));
    expect(batch).toEqual({
      accountLabel: null,
      links: [],
      outcome: 'invalid',
      outcomeMessage: 'gh returned an unexpected pull request search shape',
      truncated: false,
    });
    expect(searches).toHaveLength(1);
  });
});
