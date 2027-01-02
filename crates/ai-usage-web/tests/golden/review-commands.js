/**
 * Writes `review-commands.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/review-commands.js`.
 *
 * It holds what the handler of `/rpc` makes of the eight commands about reviews, their routing and the delegations: the
 * text of the command that it hands to the engine, or what it says is wrong with the request. Then what it answers to
 * all that an engine may say, to one that did nothing and to one that it waits for in vain, and what comes of a command
 * whose page leaves. The client of the engine is the one of the application and what it hears is played, so no agent is
 * started and no file changes.
 */
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { clientOf } from './engine.js';
import { inOrpc, shortened, telling, toldEvents, withoutOrpc } from './orpc.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (module) => import(path.join(root, module));
const [
  { createWebRpcHttpHandler },
  attempts,
  routing,
  delegations,
  { simulateE2EDelegation },
  { executeUsageEngineCommandToCompletion },
  { DELEGATION_CANCEL_RESULTS, DELEGATION_JOB_STATES, DELEGATION_TASK_CATEGORIES },
  { REVIEW_ATTEMPT_STATES, REVIEW_LAUNCH_REFUSAL_REASONS },
] = await Promise.all([
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('apps/web/src/server/work-attempts.server.ts'),
  load('apps/web/src/server/work-routing-context.server.ts'),
  load('apps/web/src/server/delegation.server.ts'),
  load('apps/web/src/server/delegation-e2e-fixture.server.ts'),
  load('apps/web/src/server/usage-engine-command.server.ts'),
  load('packages/report-core/src/delegation-vocabulary.ts'),
  load('packages/report-core/src/work-attempts.ts'),
]);

const ORIGIN = 'http://127.0.0.1:3000';
const JOB = '10000000-0000-4000-8000-000000000001';
const OTHER_JOB = '10000000-0000-4000-8000-000000000002';
const REVISION = '0123456789abcdef';
const NOW = '2026-07-15T12:00:00.000Z';

/** In a body, `~` stands for so many copies of a text, and `%` in that text for the number of the copy. */
const copiesOf = ({ count, text }) =>
  Array.from({ length: count }, (_, index) => text.replaceAll('%', String(index))).join('');
const filled = ({ body, fill }) => (fill === undefined ? body : body.replace('~', () => copiesOf(fill)));

/** `said` with the value at each of these places said otherwise. A member that is undefined is left out of the JSON. */
const changed = (said, changes) => {
  const value = structuredClone(said);
  for (const [place, change] of Object.entries(changes)) {
    const names = place.split('/').slice(1);
    const last = names.pop();
    names.reduce((within, name) => within[name], value)[last] = change;
  }
  return value;
};
/** One change for each of these values at one place. */
const each = (place, values) => values.map((value) => ({ [place]: value }));

/** What is no text of a member that needs one. */
const NO_TEXTS = [undefined, null, 7, [], {}, ''];
/** The application counts the characters of a text, and the engine its bytes: an é has two of them. */
const IDENTITIES = [
  ...NO_TEXTS,
  ' ',
  'a\u{0}b\n\u{2028}"\\',
  ...[512, 513].map((count) => 'x'.repeat(count)),
  ...[256, 257, 512, 513].map((count) => 'é'.repeat(count)),
  '🚀'.repeat(256),
];
const HARNESSES = [
  ...NO_TEXTS,
  'another',
  ...[240, 241, 256, 257].map((count) => 'x'.repeat(count)),
  ...[120, 121].map((count) => 'é'.repeat(count)),
];
/** What is no request of any of them. */
const NOTHING = ['', 'null', '[]', '7', '"one"', '{}', '{"json":{}}'];

const TARGET = { harness: 'codex', sourceSessionId: 'session-one' };
const targeted = (identities) => [
  ...each('/target', [undefined, null, 7, 'one', [], {}, [TARGET]]),
  ...each('/target/desktopSessionId', identities),
  ...each('/target/harness', HARNESSES),
  ...each('/target/sourceSessionId', identities),
  ...each('/target/more', [1]),
  ...each('/target', [{ desktopSessionId: '', harness: '', more: 1, 2: 1, sourceSessionId: 7 }]),
];

const RULE = { effect: 'forbid', id: 'never', match: { checkoutPath: '/fixture/secret' } };
const EXECUTOR = { accountScope: 'work', declaredAt: NOW, harness: 'claude-code', subscription: 'verified' };
const SAVING = {
  delegation: { models: [], rules: [RULE] },
  executors: [EXECUTOR],
  expectedRevision: REVISION,
  reviewTargets: [{ checkoutPath: '/fixture/shop', label: 'The shop' }],
};
const EMPTY = { delegation: undefined, executors: undefined, reviewTargets: undefined };
const savingOnly = (section) => ({ ...SAVING, ...EMPTY, ...section });
/** A save of so many bytes, as the application counts them. */
const savingOfBytes = (bytes, letter) => {
  const body = JSON.stringify(savingOnly({ delegation: { note: '~' } }));
  const count = Math.floor((bytes - (body.length - 1)) / Buffer.byteLength(letter));
  const missing = bytes - (body.length - 1) - count * Buffer.byteLength(letter);
  return { body: body.replace('~', `~${'x'.repeat(missing)}`), fill: { count, text: letter } };
};
const MAXIMUM_BYTES = 48 * 1024;
const listed = (section, count) => ({
  body: JSON.stringify(savingOnly({ [section]: [] })).replace('[]', '[{}~]'),
  fill: { count: count - 1, text: ',{"n":%}' },
});
/** Free JSON, which goes to the engine as `JSON.stringify` writes what `JSON.parse` read. */
const free = (json) => `{"expectedRevision":"${REVISION}","delegation":${json}}`;

const SCOPES = [
  undefined,
  null,
  7,
  'HEAD',
  [],
  {},
  { kind: 'commit' },
  { kind: 'range' },
  { commit: 'HEAD' },
  { commit: 'HEAD', kind: 'range' },
  { commit: 'HEAD', kind: 'working-tree' },
  { commit: 'HEAD', kind: 'commit', more: 1 },
  { base: 'main', head: 'topic', kind: 'range' },
  { base: 'main', head: 'topic', kind: 'commit' },
  { base: 'main', kind: 'range' },
  { base: '-a', head: '-b', kind: 'range' },
  { base: 'main', commit: 'HEAD', head: 'topic', kind: 'range' },
  ...[null, 7, '', '-', '-rf', '-a b', 'a b', 'HEAD\n', 'é', 'v1.0^{commit}', 'x'.repeat(256), 'x'.repeat(257)].map(
    (commit) => ({ commit, kind: 'commit' }),
  ),
  { commit: `-${'x'.repeat(256)}`, kind: 'commit' },
];

/**
 * Each command: the usual request, what is asked otherwise, what the engine says when it did it, and what else it may
 * say. A text among the others is a body as it is.
 */
const COMMANDS = {
  'workAttempts/start': {
    request: { action: 'read-only-review', candidateId: 'claude-code|work|large', target: TARGET },
    others: [
      ...each('/action', [...NO_TEXTS, 'Read-only-review', 'fix', ['read-only-review']]),
      ...each('/candidateId', IDENTITIES),
      ...targeted(IDENTITIES),
      { '/more': 1 },
      { '/action': 'fix', '/candidateId': '', '/more': 1, '/target/harness': 7 },
      '{"target":{"sourceSessionId":"b","harness":"a"},"candidateId":"one","candidateId":"two","action":"read-only-review"}',
    ],
    done: {
      attempt: { attemptId: 'attempt-one', reused: false, state: 'running' },
      kind: 'review-attempt',
      refusal: null,
    },
    said: [
      { '/attempt/reused': true },
      ...each('/attempt/state', [...REVIEW_ATTEMPT_STATES, 'cancelled']),
      ...each('/attempt/attemptId', IDENTITIES.slice(5)),
      ...REVIEW_LAUNCH_REFUSAL_REASONS.map((reason) => ({
        '/attempt/state': 'refused',
        '/refusal': { message: `Refused in /fixture/shop: ${reason}.`, reason },
      })),
      ...['', 'x'.repeat(512), 'x'.repeat(513), 'é'.repeat(512), 'é'.repeat(513), ' \n'].map((message) => ({
        '/refusal': { message, reason: 'pool-busy' },
      })),
      { '/refusal': { message: 'No.', reason: 'other' } },
      { '/more': 1 },
    ],
  },
  'workAttempts/stop': {
    request: { attemptId: 'attempt-one' },
    others: [
      ...each('/attemptId', IDENTITIES),
      { '/more': 1 },
      '{"attemptId":"one","__proto__":1}',
      '{"__proto__":{"attemptId":"one"}}',
      '{"attemptId":1e999}',
      '1e999',
      '{"attemptId":"one"} ',
      '{"attemptId":"one"}{}',
      '{"attemptId":"one",}',
    ],
    done: { attemptId: 'attempt-one', kind: 'review-attempt-stop', result: 'requested' },
    said: [
      ...each('/result', ['not-owned', 'already-ended', 'stopped']),
      ...each('/attemptId', ['another', ...IDENTITIES.slice(5)]),
    ],
  },
  'workAttempts/release': {
    request: { attemptId: 'attempt-one' },
    others: [...each('/attemptId', IDENTITIES), { '/more': 1 }],
    done: {
      attemptId: 'attempt-one',
      evidence: 'process-absent',
      kind: 'review-reservation-release',
      pids: [],
      releasedAt: NOW,
      result: 'released',
    },
    said: [
      ...each('/evidence', ['operator-declared-ended', null, 'outcome-recorded-late']),
      { '/evidence': null, '/releasedAt': null, '/result': 'not-held' },
      { '/evidence': null, '/pids': [1, 4242, 2 ** 53 - 1], '/releasedAt': null, '/result': 'process-found' },
      ...each('/pids', [
        Array.from({ length: 16 }, () => 7),
        Array.from({ length: 17 }, () => 7),
        [0],
        [1.5],
        [2 ** 53],
      ]),
      ...each('/releasedAt', ['2026-07-15T12:00:00Z', 'yesterday']),
      ...each('/attemptId', ['another', 'x'.repeat(513)]),
    ],
  },
  'workRouting/qualify': {
    request: { target: TARGET },
    others: [
      ...targeted([
        ...IDENTITIES.slice(0, 8),
        ...[256, 257].map((count) => 'x'.repeat(count)),
        ...[128, 256, 257].map((count) => 'é'.repeat(count)),
      ]),
      { '/more': 1 },
    ],
    done: {
      kind: 'routing-qualification',
      qualification: {
        ...routing.e2eWorkRoutingQualification({ target: TARGET }, new Date(NOW)),
        executors: { outcome: 'success', refreshed: true },
      },
    },
    said: [
      ...each('/qualification/executors/outcome', ['disabled', 'timed-out', 'observed']),
      ...each('/qualification/candidates', [[], {}]),
      ...each('/qualification/omittedCandidates', [3, -1]),
      ...each('/qualification/qualifiedAt', ['2026-07-15T12:00:00Z']),
      ...each('/qualification/reasons', [
        [],
        ['x'.repeat(480)],
        ['x'.repeat(481)],
        Array.from({ length: 13 }, () => 'x'),
      ]),
      ...each('/qualification/chosenCandidateId', [null, 'x'.repeat(512), 'x'.repeat(513), '']),
      {
        '/qualification/recommendation': { candidateId: null, kind: 'none', missing: 'Declare an executor.' },
      },
      { '/qualification/recommendation/kind': 'sure' },
      { '/qualification/candidates/0/identity': null },
      {
        '/qualification/candidates/0/identity': {
          declared: '0123456789abcdef',
          observed: 'fedcba9876543210',
          observedAt: NOW,
          state: 'contradicted',
        },
      },
      ...each('/qualification/candidates/0/harness', ['codex', 'opencode']),
      ...each('/qualification/candidates/0/model', ['claude-large', '']),
      { '/qualification/more': 1 },
    ],
  },
  'delegation/saveSettings': {
    request: SAVING,
    others: [
      ...each('/expectedRevision', [
        ...NO_TEXTS,
        ' ',
        ...[64, 65].map((count) => 'x'.repeat(count)),
        ...[32, 33].map((count) => 'é'.repeat(count)),
      ]),
      ...each('/delegation', [undefined, null, 7, 'one', [], {}, [{}], { '': null }]),
      ...each('/executors', [undefined, null, {}, 'one', [], [null], [EXECUTOR, 7], [[]], ['one'], [{}, {}]]),
      ...each('/reviewTargets', [undefined, null, {}, 'one', [], [null, {}], [7], [[]]]),
      { '/more': 1 },
      ...[EMPTY, { ...EMPTY, more: 1 }].map((none) =>
        Object.fromEntries(Object.entries(none).map(([name, value]) => [`/${name}`, value])),
      ),
      ...['delegation', 'executors', 'reviewTargets'].map((section) =>
        Object.fromEntries(Object.keys(EMPTY).flatMap((name) => (name === section ? [] : [[`/${name}`, undefined]]))),
      ),
      ...[
        '{"b":1,"10":2,"a":3,"2":4,"01":5,"-1":6}',
        '[1]',
        '{"n":[1.0,-0,0.1,1e2,1e21,1E-7,123456789012345678901234567890,1.7976931348623157e308,5e-324]}',
        '{"n":[9007199254740993,-9007199254740993,9223372036854775807,-9223372036854775808,18446744073709551615]}',
        '{"n":1e999}',
        '{"n":[{"n":-1e999}]}',
        '{"t":"\\u0041\\/\\u0001\\u007f\\u2028\\u00e9\\ud83d\\ude80\\"\\\\\\b\\f\\n\\r\\t"}',
        '{"a":1,"b":2,"a":3}',
        '{"a":{"b":[true,false,null,[],{}]}}',
        '{"undefined":"undefined","toJSON":"toJSON","constructor":{"prototype":1}}',
        '{"__proto__":{"a":1},"b":2}',
        '{"a":{"__proto__":null}}',
        '1e999',
        '[1e999]',
        '{"n":1e999},"more":1',
      ].map(free),
      ...['[{"n":1e999}]', '[{},{"n":[[1e999]]}]', '[1e999]', '[[1e999]]', '1e999'].flatMap((list) =>
        ['executors', 'reviewTargets'].map((section) => `{"expectedRevision":"${REVISION}","${section}":${list}}`),
      ),
      { '/delegation': 7, '/executors': [7, {}, null], '/expectedRevision': '', '/more': 1, '/reviewTargets': {} },
      { body: free('~'), fill: { count: 1, text: `${'{"a":['.repeat(50)}1${']}'.repeat(50)}` } },
      ...[0, 1].flatMap((more) => [
        savingOfBytes(MAXIMUM_BYTES + more, 'x'),
        savingOfBytes(MAXIMUM_BYTES + more, 'é'),
        savingOfBytes(MAXIMUM_BYTES + more, '\\n'),
      ]),
      ...[64, 65].map((count) => listed('executors', count)),
      ...[32, 33].map((count) => listed('reviewTargets', count)),
    ],
    done: { issues: [], kind: 'delegation-config', result: 'written', revision: 'fedcba9876543210' },
    said: [
      ...each('/revision', ['', 'x'.repeat(64), 'x'.repeat(65), 'é'.repeat(32), 'é'.repeat(33)]),
      { '/result': 'revision-conflict' },
      { '/result': 'revision-conflict', '/revision': 'x'.repeat(64) },
      ...[
        [],
        [{ path: 'delegation.rules[0].id', reason: 'is not a rule id' }],
        [
          { path: 'routing.executors[0].harness', reason: 'is not a known harness' },
          { path: 'routing.reviewTargets[1].checkoutPath', reason: 'is not an absolute path' },
        ],
        ...[
          ['x'.repeat(512), 'x'.repeat(512)],
          ['x'.repeat(513), 'x'],
          ['x', 'x'.repeat(513)],
          ['é'.repeat(512), 'x'],
          ['x', ''],
          ['x', 'x'.repeat(1025)],
        ].map(([where, reason]) => [{ path: where, reason }]),
        Array.from({ length: 64 }, (_, index) => ({ path: `delegation.rules[${index}]`, reason: 'is unknown' })),
        Array.from({ length: 65 }, (_, index) => ({ path: `delegation.rules[${index}]`, reason: 'is unknown' })),
        [{ path: 'delegation', reason: 'is unknown', value: 7 }],
      ].map((issues) => ({ '/issues': issues, '/result': 'invalid' })),
      { '/issues': [{ path: 'delegation', reason: 'is unknown' }] },
      { '/result': 'kept' },
    ],
  },
  'delegation/simulate': {
    request: {
      checkoutPath: '/fixture/shop',
      objective: 'Review the parser',
      scope: { commit: 'HEAD', kind: 'commit' },
      taskCategory: 'correctness',
    },
    others: [
      ...each('/checkoutPath', [
        ...NO_TEXTS,
        ' ',
        'fixture/shop',
        '~/shop',
        '/',
        '/fixture//shop/../secret/',
        '/fixture/a b\u{0}é\n',
        `/${'x'.repeat(4095)}`,
        `/${'x'.repeat(4096)}`,
        'x'.repeat(4097),
      ]),
      ...each('/objective', [...NO_TEXTS, ' ', 'Two\nlines', 'é'.repeat(2000), 'é'.repeat(2001), '🚀'.repeat(1000)]),
      ...each('/scope', SCOPES),
      ...each('/taskCategory', [...NO_TEXTS, ...DELEGATION_TASK_CATEGORIES, 'Security', ['tests']]),
      ...each('/purpose', ['delegation']),
      ...each('/request', [{}]),
      { '/checkoutPath': '', '/more': 1, '/objective': '', '/scope': { kind: 'commit', more: 1 }, '/taskCategory': 7 },
    ],
    done: {
      kind: 'delegation-qualification',
      qualification: await simulateE2EDelegation({
        checkoutPath: '/fixture/src/fixture-app',
        scope: { commit: 'HEAD', kind: 'commit' },
        taskCategory: 'correctness',
      }),
    },
    said: [
      { '/qualification': { outcome: 'refused', qualificationId: JOB, schemaVersion: 1 } },
      ...each('/qualification/schemaVersion', [2]),
      ...each('/qualification/qualificationId', ['one', JOB, JOB.replaceAll('1', 'A')]),
      ...each('/qualification/purpose', ['delegation', 'other']),
      {
        '/qualification/admissibleRouteIds': [],
        '/qualification/outcome': 'refused',
        '/qualification/refusal': {
          message: 'The checkout /fixture/shop is not admitted.',
          reason: 'checkout-not-admitted',
        },
        '/qualification/routes': [],
      },
      { '/qualification/outcome': 'refused' },
      { '/qualification/refusal': { message: 'No.', reason: 'checkout-not-admitted' } },
      ...each('/qualification/checkout', [
        null,
        { admittedBy: null, path: '/fixture/shop', projectLabel: 'shop' },
        { admittedBy: null, path: 'fixture/shop', projectLabel: 'shop' },
        { admittedBy: null, path: '/fixture/shop', projectLabel: 'x'.repeat(257) },
        { admittedBy: 'fixture', path: '/fixture/shop', projectLabel: '' },
      ]),
      ...each('/qualification/checkoutFacts', [null, {}]),
      ...each('/qualification/checkoutFacts/githubOwners/provenance', ['partial', 'guessed']),
      ...each('/qualification/checkoutFacts/githubAccount/provenance', ['partial']),
      ...each('/qualification/checkoutFacts/githubAccount/value', [null, 'x'.repeat(256), 'x'.repeat(257)]),
      ...each('/qualification/request/action', ['x'.repeat(256), 'x'.repeat(257)]),
      ...each('/qualification/request/taskCategory', ['another']),
      ...each('/qualification/versions/policyRevision', ['x', 'é']),
      ...each('/qualification/versions/qualifier', ['x'.repeat(256), 'x'.repeat(257)]),
      ...each('/qualification/scope', [null]),
      ...each('/qualification/scope/headRef', ['topic', '-topic', 'a b']),
      ...each('/qualification/appliedRules', [
        [],
        [{ applies: 'yes', effect: 'forbid', id: 'never', reason: 'x'.repeat(300) }],
        [{ applies: 'yes', effect: 'forbid', id: 'never', reason: 'x'.repeat(301) }],
        [{ applies: 'yes', effect: 'forbid', id: 'No rule id', reason: 'x' }],
        [{ applies: 'no', effect: 'forbid', id: 'never', reason: 'x' }],
      ]),
      ...each('/qualification/assumptions', [[], ['é'.repeat(300)], ['']]),
      ...each('/qualification/omittedRoutes', [4, 0.5]),
      ...each('/qualification/validUntil', ['2026-10-25T10:00:00Z']),
      ...each('/qualification/admissibleRouteIds', [[], ['another']]),
      ...each('/qualification/routes/0/label', ['', 'x'.repeat(300), 'x'.repeat(301)]),
      ...each('/qualification/routes/0/accountScope', [null, 'x'.repeat(256), 'x'.repeat(257)]),
      ...each('/qualification/routes/0/identity', [null, { declared: null, observed: 'x', state: 'Not observed.' }]),
      ...each('/qualification/routes/0/requirements/maxAttempts', [5, 6]),
      ...each('/qualification/routes/0/quota', [
        [],
        [{ label: 'x', observedAt: null, remainingPercent: 33.3, resetsAt: NOW, scope: 'model' }],
        [{ label: 'x', observedAt: null, remainingPercent: 101, resetsAt: null, scope: 'model' }],
      ]),
      ...each('/qualification/routes/0/blockers', [['other']]),
      { '/qualification/more': 1 },
    ],
  },
  'delegation/cancel': {
    request: { jobId: JOB },
    others: [
      ...each('/jobId', [
        ...NO_TEXTS,
        'one',
        JOB.replaceAll('0', 'A'),
        JOB.replaceAll('0', 'a'),
        `${JOB}\n`,
        `{${JOB}}`,
        JOB.replaceAll('-', ''),
      ]),
      { '/more': 1 },
      '{"jobId":["10000000-0000-4000-8000-000000000001"]}',
    ],
    done: { jobId: JOB, kind: 'delegation-cancel', result: 'cancelling', state: 'running' },
    said: [
      ...each('/result', [...DELEGATION_CANCEL_RESULTS, 'cancelled']),
      ...each('/state', [null, ...DELEGATION_JOB_STATES, 'cancelling']),
      ...each('/jobId', [OTHER_JOB, 'one', '']),
    ],
  },
  'delegation/recordAcceptance': {
    request: { jobId: JOB, note: 'Two findings kept.', verdict: 'accepted' },
    others: [
      ...each('/jobId', [undefined, 7, 'one']),
      ...each('/note', [...NO_TEXTS, ' ', 'Two\nlines', 'é'.repeat(2000), 'é'.repeat(2001), '🚀'.repeat(1000)]),
      ...each('/verdict', [...NO_TEXTS, 'rejected', 'taken-over', 'confirmed', ['accepted']]),
      // Who accepts is for the server to say.
      ...each('/author', ['operator', 'calling-model']),
      ...each('/authorLabel', ['web']),
      ...each('/evaluation', [{}]),
      ...each('/kind', ['acceptance']),
    ],
    done: { evaluationId: 'evaluation-one', kind: 'delegation-evaluation', refusal: null },
    said: [
      ...each('/evaluationId', [null, '', 'x'.repeat(512), 'x'.repeat(513)]),
      ...['invalid', 'not-ended', 'not-found', 'other'].map((reason) => ({
        '/evaluationId': null,
        '/refusal': { message: `Job ${JOB} is told: ${reason}.`, reason },
      })),
      ...['', 'x'.repeat(512), 'x'.repeat(513), 'é'.repeat(512), 'é'.repeat(513)].flatMap((message) =>
        ['invalid', 'not-ended', 'not-found'].map((reason) => ({
          '/evaluationId': null,
          '/refusal': { message, reason },
        })),
      ),
      { '/refusal': { message: 'No.', reason: 'invalid' } },
    ],
  },
};

/** These did nothing, or nobody knows what they did. */
const ENGINES = {
  'an engine that answers something else': { output: { kind: 'other' } },
  'an engine that answers without a result': { output: { kind: 'none' } },
  'an engine of another store': { isOfAnotherStore: true },
  'an engine whose answer is none': { isUnreadable: true },
  'an engine that takes no command now': { refusal: 'engine-busy' },
  'an engine that refuses it': { refusal: 'command-rejected' },
  'an engine that fails at it': { code: 'command-failed' },
  'an engine that stopped before it did it': { code: 'aborted' },
  'an engine that is about to stop': { status: { readiness: 'stopping' } },
  'an engine of another version of the store': { status: { storeSchemaVersion: 6 } },
};
/** The application waits for these for five minutes. Here it is told to wait for less, and says the same at the end. */
const timeoutMs = 300;
const WAITED_FOR = {
  'an engine that is not there': { isAbsent: true, timeoutMs },
  'an engine that is gone once it has the command': { isGone: true, isPending: true, timeoutMs },
};
const PENDING = { isPending: true };

/** Halves of a character, which a text of JavaScript may hold. */
const HALVES = [
  ['workAttempts/start', '/candidateId'],
  ['workAttempts/start', '/target/sourceSessionId'],
  ['workAttempts/start', '/target/desktopSessionId'],
  ['workAttempts/start', '/target/harness'],
  ['workAttempts/stop', '/attemptId'],
  ['workAttempts/release', '/attemptId'],
  ['workRouting/qualify', '/target/sourceSessionId'],
  ['workRouting/qualify', '/target/desktopSessionId'],
  ['workRouting/qualify', '/target/harness'],
  ['delegation/saveSettings', '/expectedRevision'],
  ['delegation/saveSettings', '/delegation/rules/0/match/checkoutPath'],
  // The name of a member has it.
  ['delegation/saveSettings', '/delegation/models', [{ '/half \ud800': 1 }]],
  ['delegation/saveSettings', '/executors/0/accountScope'],
  ['delegation/saveSettings', '/reviewTargets/0/checkoutPath'],
  ['delegation/saveSettings', '/reviewTargets/0/label'],
  ['delegation/simulate', '/checkoutPath'],
  ['delegation/simulate', '/objective'],
  ['delegation/recordAcceptance', '/note'],
];

/** As `context.server.ts` has it, but for the engine. */
const dependenciesOf = (request, execute) => {
  const bound = (command) => async (input) => await command(request, input, execute);
  return {
    delegation: {
      cancel: bound(delegations.cancelDelegationFromRequestForServer),
      recordAcceptance: bound(delegations.recordDelegationAcceptanceFromRequestForServer),
      saveSettings: bound(delegations.saveDelegationSettingsFromRequestForServer),
      simulate: bound(delegations.simulateDelegationFromRequestForServer),
    },
    report: {},
    session: {},
    // The router takes the skills apart when it is made.
    skills: {},
    workAttempts: {
      release: bound(attempts.releaseWorkAttemptReservationFromRequestForServer),
      start: bound(attempts.startWorkAttemptFromRequestForServer),
      stop: bound(attempts.stopWorkAttemptFromRequestForServer),
    },
    workRouting: { qualify: bound(routing.qualifyWorkRoutingFromRequestForServer) },
    workThreads: {},
  };
};
/** `page` leaves when its signal says so. What `heard` keeps is each command, and each one that was taken back. */
const responseOf = async (operation, engine, body, heard, page) => {
  const execute = (command, options) =>
    executeUsageEngineCommandToCompletion(clientOf(engine, heard.commands, heard.takenBack), command, {
      ...options,
      timeoutMs: engine.timeoutMs,
    });
  const handler = createWebRpcHttpHandler({
    createDependencies: (request) => Promise.resolve(dependenciesOf(request, execute)),
  });
  const asked = new Request(inOrpc(ORIGIN, `/${operation}`, body), page === undefined ? {} : { signal: page });
  // As a page of this server sends it.
  asked.headers.set('origin', ORIGIN);
  return await handler(asked);
};
const answered = telling(async (...asked) => {
  const response = await responseOf(...asked);
  return { answer: await withoutOrpc(response), status: response.status };
});
const nothingHeard = () => ({ commands: [], takenBack: [] });

/** The command as its text in the request to the engine: the client writes it with `JSON.stringify`. */
const textOf = (command, fill) => {
  const text = JSON.stringify(command);
  if (fill === undefined) {
    return text;
  }
  const parts = text.split(copiesOf(fill));
  if (parts.length !== 2 || text.includes('~')) {
    throw new Error(`The command does not hold the copies once: ${text.slice(0, 200)}`);
  }
  return parts.join('~');
};

/** The usual request and what is said of it. All the rest is told by how it differs. */
const usual = async () => {
  const items = [];
  for (const [operation, { done, request }] of Object.entries(COMMANDS)) {
    const heard = nothingHeard();
    const { answer, events, status } = await answered(operation, { output: done }, JSON.stringify(request), heard);
    if (status !== 200 || heard.commands.length !== 1) {
      throw new Error(`${operation} was answered with ${status} ${JSON.stringify(answer)}`);
    }
    items.push({ operation, request, output: done, command: textOf(heard.commands[0]), answer, events });
  }
  return items;
};
const questioned = async () => {
  const items = [];
  for (const [operation, { done, others, request }] of Object.entries(COMMANDS)) {
    for (const other of [...others, ...NOTHING]) {
      const isAsked = typeof other !== 'string' && other.body !== undefined;
      const question = isAsked
        ? other
        : { body: typeof other === 'string' ? other : JSON.stringify(changed(request, other)) };
      const heard = nothingHeard();
      const told = await answered(operation, { output: done }, filled(question), heard);
      const [command] = heard.commands;
      if (command === undefined) {
        items.push({ operation, ...question, ...told });
        continue;
      }
      if (told.status !== 200) {
        throw new Error(`${question.body} was answered with ${JSON.stringify(told.answer)}`);
      }
      items.push({ operation, ...question, command: textOf(command, question.fill) });
    }
  }
  return items;
};
const saidOtherwise = async () => {
  const items = [];
  for (const [operation, { done, request, said }] of Object.entries(COMMANDS)) {
    for (const changes of said) {
      const engine = { output: changed(done, changes) };
      const heard = nothingHeard();
      const told = await answered(operation, engine, JSON.stringify(request), heard);
      if (heard.commands.length !== 1) {
        throw new Error(`${operation} was not asked once: ${JSON.stringify(changes)}`);
      }
      items.push({ operation, changes, ...told });
    }
  }
  return items;
};
const played = async (engines) => {
  const items = [];
  for (const [operation, { request }] of Object.entries(COMMANDS)) {
    for (const [name, engine] of Object.entries(engines)) {
      const heard = nothingHeard();
      const told = await answered(operation, engine, JSON.stringify(request), heard);
      const isAsked = heard.commands.length === 1;
      if (engine.isGone && !isAsked) {
        throw new Error(`${operation} was not asked in time. Run this again when the machine is less busy.`);
      }
      items.push({ operation, name, engine, isAsked, ...told });
    }
  }
  return items;
};
const left = async () => {
  const items = [];
  for (const [operation, { request }] of Object.entries(COMMANDS)) {
    toldEvents();
    const heard = nothingHeard();
    const page = new AbortController();
    let isOver = false;
    const response = responseOf(operation, PENDING, JSON.stringify(request), heard, page.signal)
      .catch(() => null)
      .finally(() => {
        isOver = true;
      });
    while (heard.commands.length === 0) {
      if (isOver) {
        throw new Error(`${operation} was answered without a command`);
      }
      await sleep(1);
    }
    page.abort();
    await response;
    items.push({ operation, isTakenBack: heard.takenBack.length === 1, events: toldEvents().map(shortened) });
  }
  return items;
};
const halved = async () => {
  const items = [];
  // A folder is known by its first character.
  for (const [operation, place, half = '/half \ud800'] of HALVES) {
    const { done, request } = COMMANDS[operation];
    const body = JSON.stringify(changed(request, { [place]: half }));
    const heard = nothingHeard();
    const { status } = await answered(operation, { output: done }, body, heard);
    items.push({ operation, place, body, status, command: textOf(heard.commands[0]) });
  }
  return items;
};

// The causes of the refusals go to the output of a server.
console.error = () => undefined;
const answers = {
  usual: await usual(),
  questions: await questioned(),
  outputs: await saidOtherwise(),
  engines: await played(ENGINES),
  waits: await played(WAITED_FOR),
  leaving: await left(),
  halves: await halved(),
};
const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
const parts = Object.entries(answers).map(([name, items]) => `${JSON.stringify(name)}: ${lines(items)}`);
await Bun.write(path.join(import.meta.dir, 'review-commands.json'), `{\n${parts.join(',\n')}\n}\n`);
console.log(
  Object.entries(answers)
    .map(([name, items]) => `${items.length} ${name}`)
    .join(', '),
);
