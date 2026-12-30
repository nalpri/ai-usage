/**
 * Writes `work-routing.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/work-routing.js`.
 *
 * It holds what the handler of `/rpc` answers about the store of `review-store.js` and the settings of some homes: the
 * reviews, where one may run, the settings of the delegations and the delegations themselves. An answer is written as the
 * Rust server sends it: without the envelope of oRPC, and with `<home>` where the settings are. What waits for somebody is
 * in `work-attention.js`, but for the stores that nobody can read. Each store and each home is in a directory made for the
 * run and removed after it.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { inOrpc, telling, withoutOrpc } from './orpc.js';
import { at, declaration, JOBS as HANDED_OVER, HERE, NOW, writeReviewStore } from './review-store.js';

// A time without an offset is one of the machine. The tests of the Rust server are in this zone too.
process.env.TZ = 'America/New_York';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ handleWebRpcRequest }, { canonicalJson }] = await Promise.all([
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('packages/report-core/src/delegation-request.ts'),
]);

const ORIGIN = 'http://127.0.0.1:3000';
/** A longer answer is written as its digest. */
const MAXIMUM_WRITTEN_BYTES = 9000;
/** What none of the questions reads. */
const NOT_READ = ['work_', 'pull_request', 'jira_', 'checkout_', 'codex_', 'session_', 'skill_', 'usage_rows'];
const STORE = 'reviews';

const long = (units) => 'é'.repeat(units);
const times = (count, make) => Array.from({ length: count }, (_, index) => make(index));

/** Stands in the settings where nobody but their owner may read. */
const SECRET = 'synthetic-secret';
const MODEL = {
  alias: 'large',
  declaredAt: '2026-07-01T10:00',
  discouragedFor: ['documentation'],
  harnesses: ['claude-code'],
  id: 'large',
  nativeId: 'claude-large',
  note: 'Slow.',
  provider: 'anthropic',
  recommendedFor: ['correctness'],
  resolvedVersion: '20260701',
};
const DELEGATION = {
  defaults: { identityEvidence: 'observed', maxAttempts: 3, reservePercent: 20 },
  models: [
    MODEL,
    { ...MODEL, alias: undefined, harnesses: ['codex'], id: 'gpt', nativeId: 'gpt-large', provider: 'openai' },
    {
      ...MODEL,
      alias: undefined,
      id: 'unused',
      nativeId: 'claude-unused',
      note: undefined,
      resolvedVersion: undefined,
    },
  ],
  preferences: { harnesses: ['claude-code'], models: ['large'], nearResetMinutes: 90.5 },
  routes: [
    {
      accountScope: 'work',
      context: 'professional',
      harness: 'claude-code',
      label: 'Claude at work',
      maxConcurrent: 2,
    },
    { accountScope: 'work', context: 'professional', harness: 'codex', reservePercent: 30 },
    { accountScope: 'home', context: 'personal', harness: 'codex' },
  ],
  rules: [
    { description: 'Work stays at work', effect: 'restrict', id: 'work', routes: { accountScopes: ['work'] } },
    { effect: 'require', id: 'careful', match: { githubOwner: 'example' }, require: { maxAttempts: 1 } },
    { effect: 'forbid', id: 'never', match: { checkoutPath: '/fixture/secret/' } },
  ],
};
const CONFIG = {
  campaignLabelOverrides: [{ campaignKey: 'a campaign', label: SECRET }],
  delegation: DELEGATION,
  github: {
    accounts: [{ ghUser: 'gardener', host: 'github.com', owner: 'example' }],
    hostAliases: { 'git.fixture.test': `${SECRET}.fixture.test` },
  },
  routing: {
    executors: [
      declaration(),
      declaration({
        accountFingerprint: undefined,
        alternateModels: undefined,
        effort: null,
        harness: 'codex',
        model: null,
      }),
      declaration({ accountScope: 'forbidden', authorization: 'forbidden', declaredAt: '2026-07-01T10:00' }),
    ],
    reviewTargets: [{ checkoutPath: '/fixture//shop/', label: 'The shop' }, { checkoutPath: '/fixture/garden' }],
  },
};
const changed = (change) => ({ ...CONFIG, ...change });
const routed = (change) => changed({ routing: { ...CONFIG.routing, ...change } });
const delegated = (change) => changed({ delegation: { ...DELEGATION, ...change } });
/** Entries that are left out, each with its place and what is wrong with it, beside good ones. */
const PARTLY_WRONG = changed({
  delegation: {
    ...DELEGATION,
    defaults: { ...DELEGATION.defaults, maxAttempts: 9 },
    models: [MODEL, MODEL, { ...MODEL, id: 'Capitals' }, { ...MODEL, more: SECRET }, 7],
    preferences: { models: ['large', 7] },
    routes: [...DELEGATION.routes, { ...DELEGATION.routes[0], label: 'Again' }, { accountScope: 'work' }],
    rules: [...DELEGATION.rules, { effect: 'allow', id: 'odd' }],
  },
  routing: {
    executors: [
      { ...declaration(), token: SECRET },
      declaration(),
      declaration(),
      declaration({ harness: 'cursor' }),
      declaration({ declaredAt: 'yesterday' }),
      null,
    ],
    reviewTargets: [
      { checkoutPath: 'relative' },
      { checkoutPath: '/fixture/shop/../secret' },
      { checkoutPath: '/fixture/shop' },
      { checkoutPath: '/fixture//shop/' },
      { checkoutPath: '/fixture/garden', label: ' ' },
      { checkoutPath: '/fixture/garden', more: SECRET },
      7,
      ...times(30, (index) => ({ checkoutPath: `/fixture/${index}` })),
    ],
  },
});

/** An account whose name has so many characters. The label of its route has 29 more. */
const withAccount = (units) => ({ config: routed({ executors: [declaration({ accountScope: long(units) })] }) });
/** The files of each home: its settings, and what names the machine. */
const HOMES = {
  sound: {},
  'without a file': { config: null, machine: null },
  'without a name for the machine': { machine: null },
  'partly wrong': { config: PARTLY_WRONG },
  'settings that are no JSON': { config: '{"routing":' },
  'settings that are a list': { config: '[]' },
  'a machine that is no JSON': { machine: '{' },
  'a list in the place of the accounts': { config: changed({ routing: { executors: {} } }) },
  'nothing about delegations': { config: changed({ delegation: undefined, github: undefined }) },
  'delegations that are no object': { config: changed({ delegation: [SECRET] }) },
  'a field of the delegations that nobody knows': { config: delegated({ more: SECRET }) },
  'a route with a label as long as can be': withAccount(227),
  'a route with a label longer by a character': withAccount(228),
  'a reserve that is no whole number': {
    config: delegated({ defaults: { reservePercent: 12.5 } }),
  },
  'a reserve of a rule that is no whole number': {
    config: delegated({ rules: [{ effect: 'require', id: 'half', require: { reservePercent: 12.5 } }] }),
  },
  'as many accounts of GitHub as are told': {
    config: changed({
      github: {
        accounts: times(16, (index) => ({ ghUser: `user-${index}`, host: 'github.com', owner: `owner-${index}` })),
      },
    }),
  },
  'more accounts of GitHub than are told': {
    config: changed({
      github: {
        accounts: times(17, (index) => ({ ghUser: `user-${index}`, host: 'github.com', owner: `owner-${index}` })),
      },
    }),
  },
  'a field with a name that is long': { config: routed({ executors: [{ ...declaration(), [long(600)]: 1 }] }) },
  'more mistakes than are told': {
    config: routed({ executors: times(70, () => 7), reviewTargets: times(40, () => 7) }),
  },
  'more mistakes than the settings tell': {
    config: changed({
      delegation: { ...DELEGATION, rules: times(300, () => 7) },
      routing: { executors: times(300, () => 7), reviewTargets: times(300, () => 7) },
    }),
  },
  'more routes than are told': {
    config: delegated({
      routes: times(33, (index) => ({ accountScope: `scope-${index}`, context: 'personal', harness: 'codex' })),
    }),
  },
  'more accounts than are told as routes': {
    config: routed({ executors: times(20, (index) => declaration({ accountScope: `scope-${index}` })) }),
  },
  'an account that another machine has too': {
    config: changed({
      delegation: {
        ...DELEGATION,
        routes: [
          { ...DELEGATION.routes[0], context: 'personal', label: 'On the laptop', machineId: 'laptop' },
          { ...DELEGATION.routes[0], label: 'On the desk', machineId: HERE.id },
        ],
      },
      routing: { executors: [declaration(), declaration({ machineId: 'laptop' })] },
    }),
  },
  'a checkout that has every other in it': { config: routed({ reviewTargets: [{ checkoutPath: '/' }] }) },
  'checkouts as long as can be, and longer': {
    config: routed({
      reviewTargets: [
        ...[256, 257].map((units) => ({ checkoutPath: `/fixture/${units}`, label: long(units) })),
        ...[4096, 4097].map((units) => ({ checkoutPath: `/${long(units - 1)}` })),
      ],
    }),
  },
  'an account for each project': {
    config: routed({
      executors: [
        declaration({ targets: [{ kind: 'project', projectLabel: 'shop' }] }),
        declaration({
          accountScope: 'home',
          targets: [{ kind: 'project', projectLabel: 'garden' }],
          subscription: 'api',
        }),
      ],
    }),
  },
};
const textOf = (content, whole) => {
  if (content === undefined) {
    return JSON.stringify(whole);
  }
  return content === null || typeof content === 'string' ? content : JSON.stringify(content);
};
const homes = Object.entries(HOMES).map(([name, { config, machine }]) => ({
  config: textOf(config, CONFIG),
  machine: textOf(machine, HERE),
  name,
}));

/** The settings beside the program, which these questions are not about. */
const INSTALLATION = JSON.stringify({
  routing: { executors: [], reviewTargets: [{ checkoutPath: '/fixture/shop-beside' }] },
});

const LIST = '/workAttempts/list';
const CONTEXT = '/workRouting/context';
const SETTINGS = '/delegation/settings';
const JOBS = '/delegation/jobs';
const ATTENTION = '/work/attention';
const of = (procedure, ...inputs) =>
  inputs.map((input) => ({ procedure, question: typeof input === 'string' ? input : JSON.stringify(input) }));
const about = (harness, sourceSessionId) => ({ target: { harness, sourceSessionId } });
const EACH = [
  ...of(LIST, { limit: 50 }, about('claude', 'cwd')),
  ...of(CONTEXT, {}),
  ...of(SETTINGS, {}),
  ...of(JOBS, {}),
];
const ALL = [...of(ATTENTION, {}), ...EACH];
const TARGETS = [
  about('claude', 'worktree'),
  about('claude', 'twice'),
  about('claude', 'beside'),
  about('claude', 'nowhere'),
  about('claude', 'served'),
  about('codex', 'served'),
  about('codex', 'relative'),
  about('codex', 'cwd'),
  about('codex', 'often'),
  about('nobody', 'nothing'),
];
/** What none of the four has anything to say to. */
const NO_REQUESTS = ['', 'null', '[]', '7', '"one"', '{"more":1}', '1e999'];
const NO_LIMITS = [0, 51, 1.5, 0.5, -1, '1', null, [], {}].map((limit) => ({ limit }));
const REFUSED = [
  ...[LIST, CONTEXT, SETTINGS, JOBS].flatMap((procedure) => of(procedure, ...NO_REQUESTS)),
  ...[LIST, JOBS].flatMap((procedure) => of(procedure, ...NO_LIMITS, '{"limit":1e999}', '{"limit":-1e999}')),
  ...of(
    LIST,
    ...[null, [], 7, {}, { harness: 'claude' }, { harness: 7, sourceSessionId: null }].map((target) => ({ target })),
    { target: { ...about('claude', 'cwd').target, more: 1 } },
    '{"target":1e999}',
    about('', ''),
    about(long(128), long(512)),
    about(long(129), long(513)),
    about(long(256), 'one'),
    about(long(257), 'one'),
    { limit: 0, more: 1, target: { more: 1 } },
  ),
  ...of(JOBS, ...[null, 1, 'true', {}].map((liveOnly) => ({ liveOnly })), { limit: 0, liveOnly: 0, more: 1 }),
];

const ofReview = (id, change) => `UPDATE review_attempts SET ${change} WHERE attempt_id = '${id}';`;
const ofJob = (name, change) => `UPDATE delegation_jobs SET ${change} WHERE job_id = '${HANDED_OVER[name]}';`;
/** What no writer leaves is written all the same. */
const UNCHECKED = 'PRAGMA ignore_check_constraints = ON;';
const longText = (characters) => `replace(hex(zeroblob(${characters})), '00', 'é')`;
/** The store reads a name of so many characters. It is longer than what a command names, which is counted in bytes. */
const LONG_ID = longText(300);
/** A list in JSON of so many texts of so many times this character. */
const longTexts = (count, units, character) => `json((
  WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < ${count})
  SELECT json_group_array(replace(hex(zeroblob(${units})), '00', '${character}')) FROM numbers))`;
/** The view of this delegation leaves out some of what was not looked at. Its objective has so many characters. */
const longView = (characters) => `UPDATE delegation_jobs SET
  request_json = json_set(request_json, '$.objective', replace(hex(zeroblob(${characters})), '00', 'x')),
  result_json = json_set(result_json, '$.review.coverage.notReviewed', ${longTexts(50, 512, '語')})
  WHERE job_id = '${HANDED_OVER.finished}';`;
/** So many more clients, of machines that nobody else knows. */
const moreClients = (
  count,
) => `WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < ${count})
  INSERT INTO executor_observations (machine_id, harness, observed_at, outcome, auth_state, auth_evidence)
  SELECT 'machine-' || printf('%03d', n), 'codex', '2026-07-15T11:00:00.000Z', 'observed', 'logged-in', 'it says so'
  FROM numbers;`;
/** What a client of a machine of its own has in one column each time. All the rest of it can be read. */
const ODD_CLIENTS = [
  ['harness', "'cursor'"],
  ['machine_id', "' '"],
  ['machine_id', longText(257)],
  ['observed_at', "'yesterday'"],
  ['outcome', "'future'"],
  ['auth_evidence', "' '"],
  ['auth_evidence', longText(257)],
  ...["''", "'one' || char(10)", "x'31'", longText(256), longText(257)].map((version) => ['version', version]),
  ...["''", longText(64), longText(65)].map((method) => ['auth_method', method]),
  ...["''", longText(4096), longText(4097)].map((file) => ['binary_path', file]),
  ...['0123456789abcdef', '0123456789ABCDEF', '0123456789abcde'].map((digits) => [
    'account_fingerprint',
    `'${digits}'`,
  ]),
];
const oddClients = ODD_CLIENTS.map(([column, value], index) => {
  const client = {
    auth_evidence: "'it says so'",
    auth_state: "'logged-in'",
    harness: "'claude-code'",
    machine_id: `'odd-${index}'`,
    observed_at: `'${at(-10)}'`,
    outcome: "'observed'",
    [column]: value,
  };
  const [columns, values] = [Object.keys(client), Object.values(client)].map((list) => list.join(', '));
  return `INSERT INTO executor_observations (${columns}) VALUES (${values});`;
});
/** Delegations of which one answer cannot have all. The texts of each have so many characters, and an objective so many. */
const longJobs = (texts, objective) => `UPDATE delegation_jobs SET request_json = json_set(request_json,
    '$.objective', replace(hex(zeroblob(900)), '00', '😀'),
    '$.constraints', ${longTexts(12, texts, 'é')}, '$.criteria', ${longTexts(12, texts, 'é')});
  UPDATE delegation_jobs SET request_json = json_set(request_json,
    '$.objective', replace(hex(zeroblob(${objective})), '00', 'x')) WHERE job_id = '${HANDED_OVER.finished}';`;
/** Statements of SQLite, each for a copy of its own of the store, what is asked then, and in which home. */
const DAMAGES = {
  'a store of an older version': ['PRAGMA user_version = 4;', EACH],
  'a store of a newer version': ['PRAGMA user_version = 6;', EACH],
  'no table of reviews': ['DROP TABLE review_attempts;', EACH],
  'reviews without one of their columns': ['ALTER TABLE review_attempts DROP COLUMN stop_confirmed_at;', EACH],
  'no table of delegations': ['DROP TABLE delegation_evaluations; DROP TABLE delegation_jobs;', EACH],
  'no table of what was seen of the clients': ['DROP TABLE executor_observations;', EACH],
  'clients without the digest of their account': [
    'ALTER TABLE executor_observations DROP COLUMN account_fingerprint;',
    EACH,
  ],
  'no table of the limits': ['DROP TABLE provider_quota_windows;', EACH],
  'no table of the report': ['DROP TABLE served_report_rows;', EACH],
  'no report': ['DELETE FROM served_report_current;', EACH],
  'no registry of Claude Desktop': [
    'DROP TABLE claude_desktop_turn_declarations; DROP TABLE claude_desktop_sessions;',
    EACH,
  ],
  'reviews that are not what a review is': [
    `${UNCHECKED} ${ofReview('running', "guarantee_json = '{}'")} ${ofReview('lost-and-held', "target_harness = ''")}
     ${ofReview('lost-and-released', "scope_json = '[]'")} ${ofReview('failed', "state = 'future'")}
     ${ofReview('refused', `attempt_id = ${LONG_ID}, validations_json = '{}'`)}
     ${ofReview('requested', "validations_json = '7', attempt_id = 'a' || char(10)")}`,
    of(LIST, {}, { limit: 50 }, { limit: 3 }, about('claude', 'cwd')),
  ],
  'a review whose JSON is cut': [
    ofReview('finished', "validations_json = '{'"),
    of(LIST, {}, about('claude', 'cwd'), about('codex', 'served')),
  ],
  'a declaration that cannot be read any more': [
    ofReview('finished', "declaration_json = '{}'"),
    of(LIST, about('claude', 'cwd')),
  ],
  'a candidate that its declaration does not have': [
    `${ofReview('finished', "candidate_id = 'declared:nobody'")} ${ofReview('running', "candidate_id = candidate_id || '-more'")}`,
    of(LIST, about('claude', 'cwd')),
  ],
  ...Object.fromEntries(
    ['failure_reason', 'result_excerpt', 'project_label', 'session_title'].map((column) => [
      `a review whose ${column.replace('_', ' ')} is empty`,
      [
        `${UNCHECKED} ${ofReview('failed', `${column} = ''`)}`,
        of(LIST, about('claude', 'cwd'), about('codex', 'served')),
      ],
    ]),
  ),
  'a time of a review that is written in another way': [
    ofReview('finished', "ended_at = '2026-07-15T07:17:00-04:00', started_at = '2026-07-15T11:16:00Z'"),
    of(LIST, about('claude', 'cwd')),
  ],
  'a review of a Session that the report has twice': [
    `UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.source.sourceSessionId', 'review-of-claude')
     WHERE json_extract(source_row_json, '$.source.sourceSessionId') = 'cwd';`,
    [...of(LIST, about('claude', 'cwd')), ...of(JOBS, { limit: 5 })],
  ],
  'a report that is not complete': [
    'UPDATE served_report_revisions SET complete = 0;',
    [...of(LIST, about('claude', 'cwd')), ...of(JOBS, { limit: 5 })],
  ],
  'an older report beside the served one': [
    `CREATE TEMP TABLE revisions AS SELECT * FROM served_report_revisions;
     UPDATE revisions SET revision = 'older';
     INSERT INTO served_report_revisions SELECT * FROM revisions;
     CREATE TEMP TABLE older AS SELECT * FROM served_report_rows;
     UPDATE older SET revision = 'older', row_id = 'older-' || row_id, ordinal = ordinal + 100;
     INSERT INTO served_report_rows SELECT * FROM older;`,
    [...of(LIST, about('claude', 'cwd')), ...of(JOBS, { limit: 5 })],
  ],
  'delegations that are not what a delegation is': [
    `${UNCHECKED} ${ofJob('running', "request_json = '{}'")} ${ofJob('refused', "state = 'future'")}
     UPDATE delegation_evaluations SET checks_json = '7' WHERE verdict = 'rejected';`,
    [...of(JOBS, {}, { limit: 50 }, { liveOnly: true }), ...of(SETTINGS, {})],
  ],
  'an evaluation whose checks are null': [
    "UPDATE delegation_evaluations SET checks_json = 'null' WHERE verdict = 'rejected';",
    of(JOBS, {}),
  ],
  'a delegation whose JSON is cut': [
    ofJob('finished', "request_json = '{'"),
    [...of(JOBS, {}, { liveOnly: true }), ...of(SETTINGS, {})],
  ],
  'an evaluation whose JSON is cut': [
    "UPDATE delegation_evaluations SET checks_json = '{' WHERE verdict = 'rejected';",
    of(JOBS, {}, { limit: 1 }),
  ],
  'delegations for clients that nobody knows': [
    `${UNCHECKED} ${ofJob('refused-1', "executor_harness = 'gone'")} ${ofJob('refused-2', 'executor_harness = NULL')}`,
    of(SETTINGS, {}),
  ],
  'a model whose name is too long': [ofJob('by-codex', `model_requested = ${LONG_ID}`), EACH],
  'a client whose state nobody knows': [
    `${UNCHECKED} UPDATE executor_observations SET auth_state = 'future' WHERE harness = 'claude-code';`,
    [...of(CONTEXT, {}), ...of(SETTINGS, {})],
  ],
  'a client that says that it is paid by use': [
    "UPDATE executor_observations SET auth_method = 'Console' WHERE harness = 'claude-code';",
    [...of(CONTEXT, {}), ...of(SETTINGS, {})],
  ],
  'clients of which one thing cannot be read': [
    `${UNCHECKED} ${oddClients.join(' ')}`,
    of(CONTEXT, {}),
    'without a name for the machine',
  ],
  // The store has three clients already.
  'as many clients as are told': [moreClients(61), of(CONTEXT, {}), 'without a name for the machine'],
  'more clients than are told': [moreClients(62), of(CONTEXT, {}), 'without a name for the machine'],
  'a client that was seen twice at one time': [
    `INSERT INTO executor_observations (machine_id, harness, observed_at, version, outcome, auth_state, auth_evidence)
     SELECT machine_id, harness, observed_at, '1.2.4', outcome, auth_state, auth_evidence
     FROM executor_observations WHERE observed_at = '${at(-10)}';`,
    of(CONTEXT, {}),
  ],
  'times of clients that have no offset': [
    "UPDATE executor_observations SET observed_at = '2026-07-15T07:49' WHERE machine_id = 'desk';",
    [...of(CONTEXT, {}), ...of(SETTINGS, {})],
  ],
  'a limit whose reset is written in another way': [
    `UPDATE provider_quota_windows SET reset_at = '2026-07-15T13:30:00Z' WHERE provider_window_id = 'primary';`,
    of(SETTINGS, {}),
  ],
  'a limit that is used more than once': [
    `${UNCHECKED} UPDATE provider_quota_windows SET used_percent = 120, remaining_percent = 0
     WHERE provider_window_id = 'primary';`,
    of(SETTINGS, {}),
  ],
  'limits that tell only what is used, or nothing': [
    `UPDATE provider_quota_windows SET remaining_percent = NULL WHERE provider_window_id = 'primary';
     UPDATE provider_quota_windows SET remaining_percent = NULL, used_percent = NULL WHERE provider_window_id = 'weekly';`,
    of(SETTINGS, {}),
  ],
  'limits with a label that is cut, and one that just is not': [
    `UPDATE provider_quota_windows SET label = ${longText(301)} WHERE provider_window_id = 'primary';
     UPDATE provider_quota_windows SET label = ${longText(300)} WHERE provider_window_id = 'weekly';`,
    of(SETTINGS, {}),
  ],
  'more limits than are told': [
    `WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 40)
     INSERT INTO provider_quota_windows (observation_id, provider_window_id, label, scope, remaining_percent, blocked)
     SELECT observation_id, 'more-' || printf('%02d', n), 'More ' || n, 'global', n, 0
     FROM (SELECT DISTINCT observation_id FROM provider_quota_windows), numbers;`,
    of(SETTINGS, {}),
  ],
  'delegations that together are too long': [
    longJobs(500, 900),
    of(JOBS, {}, { limit: 17 }, { limit: 18 }, { limit: 50 }),
  ],
  'a home on another machine': [
    "UPDATE review_attempts SET machine_id = 'laptop';",
    of(LIST, {}, about('claude', 'cwd')),
  ],
};

// The clock of the questions.
const RealDate = Date;
globalThis.Date = new Proxy(RealDate, {
  construct: (target, inputs, newTarget) => Reflect.construct(target, inputs.length === 0 ? [NOW] : inputs, newTarget),
  get: (target, property, receiver) => (property === 'now' ? () => NOW : Reflect.get(target, property, receiver)),
});
// The causes of the refusals go to the output of a server.
console.error = () => undefined;

const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-'));
const homeOf = (name) => path.join(directory, `home-${homes.findIndex((home) => home.name === name)}`);
const answered = telling(async ({ procedure, question }) => {
  const response = await handleWebRpcRequest(inOrpc(ORIGIN, procedure, question));
  const text = canonicalJson(await withoutOrpc(response)).replaceAll(process.env.HOME, '<home>');
  if (text.includes(SECRET)) {
    throw new Error(`${procedure} tells a secret.`);
  }
  const bytes = Buffer.byteLength(text);
  const answer =
    bytes > MAXIMUM_WRITTEN_BYTES
      ? { bytes, digest: createHash('sha256').update(text).digest('hex') }
      : { answer: JSON.parse(text) };
  return { ...answer, status: response.status };
});

const exchanges = [];
const ask = async (damage, home, questions, dbPath) => {
  process.env.HOME = homeOf(home);
  process.env.AI_USAGE_DATABASE_PATH = dbPath;
  for (const asked of questions) {
    exchanges.push({ damage, home, ...asked, ...(await answered(asked)) });
  }
};
/** The delegations of one answer, once these statements changed the store. */
const jobsAfter = async (dbPath, statements, limit) => {
  const copy = new Database(dbPath);
  copy.run(statements);
  copy.close(true);
  process.env.AI_USAGE_DATABASE_PATH = dbPath;
  return withoutOrpc(await handleWebRpcRequest(inOrpc(ORIGIN, JOBS, JSON.stringify({ limit }))));
};
/** The largest of these lengths for which `told` says what it says for the least one. */
const longest = async (least, most, told) => {
  const first = await told(least);
  let [fitting, tooLong] = [least, most];
  while (tooLong - fitting > 1) {
    const middle = Math.floor((fitting + tooLong) / 2);
    [fitting, tooLong] = (await told(middle)) === first ? [middle, tooLong] : [fitting, middle];
  }
  if ((await told(tooLong)) === first) {
    throw new Error('No length changes what is told.');
  }
  return fitting;
};
try {
  process.env.AI_USAGE_ROOT_DIR = path.join(directory, 'installation');
  await mkdir(process.env.AI_USAGE_ROOT_DIR, { mode: 0o700 });
  await writeFile(path.join(process.env.AI_USAGE_ROOT_DIR, 'config.json'), INSTALLATION, { mode: 0o600 });
  for (const { config, machine, name } of homes) {
    const settings = path.join(homeOf(name), '.config', 'ai-usage');
    await mkdir(settings, { mode: 0o700, recursive: true });
    for (const [file, text] of Object.entries({ 'config.json': config, 'machine.json': machine })) {
      if (text !== null) {
        await writeFile(path.join(settings, file), text, { mode: 0o600 });
      }
    }
  }
  process.env.HOME = homeOf('without a file');
  const dbPath = path.join(directory, 'store', 'usage-store.sqlite');
  await writeReviewStore(dbPath);
  const database = new Database(dbPath);
  database.run('PRAGMA wal_checkpoint(TRUNCATE)');
  const tables = database.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
  const rows = tables
    .values()
    .flat()
    .filter((table) => !NOT_READ.some((name) => table.startsWith(name)))
    .flatMap((table) => {
      const statement = database.query(`SELECT * FROM ${table}`);
      return statement.values().map((row) => ({ store: STORE, table, columns: statement.columnNames, row }));
    });
  database.close(true);

  const sound = [
    ...ALL,
    ...of(LIST, {}, { limit: 1 }, { limit: 3, ...about('claude', 'cwd') }, ...TARGETS),
    ...of(JOBS, { limit: 1 }, { limit: 50 }, { liveOnly: true }, { limit: 1, liveOnly: true }, { liveOnly: false }),
    ...REFUSED,
  ];
  await ask(null, 'sound', sound, dbPath);
  for (const { name } of homes.slice(1)) {
    await ask(null, name, EACH, dbPath);
  }
  // The longest objective beside which nothing more is left out of a view, or of an answer, and one longer by a character.
  const probed = path.join(directory, 'probed.sqlite');
  await cp(dbPath, probed);
  const inView = await longest(1, 1600, async (characters) =>
    JSON.stringify((await jobsAfter(probed, longView(characters), 5)).jobs[4].truncation),
  );
  DAMAGES['a delegation as long as can be'] = [longView(inView), of(JOBS, { limit: 5 })];
  DAMAGES['a delegation longer by a character'] = [longView(inView + 1), of(JOBS, { limit: 5 })];
  const untold = (...lengths) => jobsAfter(probed, longJobs(...lengths), 50).then(({ omitted }) => omitted);
  // First all of them nearly fill an answer, then one of them does it to the byte.
  await cp(dbPath, probed);
  const texts = await longest(400, 500, (characters) => untold(characters, 1));
  const inAnswer = await longest(1, 1600, (characters) => untold(texts, characters));
  DAMAGES['delegations that together are as long as can be'] = [longJobs(texts, inAnswer), of(JOBS, { limit: 50 })];
  DAMAGES['delegations that together are longer by a character'] = [
    longJobs(texts, inAnswer + 1),
    of(JOBS, { limit: 50 }),
  ];
  for (const [index, [name, [statements, questions, home = 'sound']]] of Object.entries(DAMAGES).entries()) {
    const damaged = path.join(directory, `damage-${index}`, 'usage-store.sqlite');
    await mkdir(path.dirname(damaged), { mode: 0o700 });
    await cp(dbPath, damaged);
    const copy = new Database(damaged);
    copy.run('PRAGMA foreign_keys = OFF');
    copy.run(statements);
    copy.close(true);
    await ask(name, home, questions, damaged);
  }
  const unreadable = path.join(directory, 'unreadable', 'usage-store.sqlite');
  await mkdir(path.dirname(unreadable), { mode: 0o700 });
  await writeFile(unreadable, 'This is no database. '.repeat(100), { mode: 0o600 });
  await ask('no database', 'sound', ALL, unreadable);
  const missing = path.join(directory, 'nothing', 'usage-store.sqlite');
  await ask('no store', 'sound', [...ALL, ...REFUSED.slice(-3)], missing);
  await ask('no store', 'without a file', EACH, missing);

  const held = new Database(path.join(directory, 'store', 'usage-store.sqlite'));
  held.run('PRAGMA locking_mode = EXCLUSIVE');
  held.run('BEGIN EXCLUSIVE');
  held.run('CREATE TABLE held (one)');
  await ask('a store that somebody holds', 'sound', ALL, dbPath);
  held.close();

  process.env.VITE_AI_USAGE_DEMO = '1';
  const demo = [];
  for (const { procedure, question } of ALL) {
    const response = await handleWebRpcRequest(inOrpc(ORIGIN, procedure, question));
    demo.push({ procedure, question, status: response.status, text: await response.text() });
  }

  const damages = Object.entries(DAMAGES).map(([name, [statements]]) => ({ name, statements }));
  const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
  await Bun.write(
    path.join(import.meta.dir, 'work-routing.json'),
    `{\n"now": ${JSON.stringify(at(0))},\n"secret": ${JSON.stringify(SECRET)},\n"installation": ${JSON.stringify(INSTALLATION)},\n"rows": ${lines(rows)},\n"homes": ${lines(homes)},\n"damages": ${lines(damages)},\n"exchanges": ${lines(exchanges)},\n"demo": ${lines(demo)}\n}\n`,
  );
  const refused = exchanges.filter(({ status }) => status !== 200).length;
  console.log(`${rows.length} rows, ${homes.length} homes, ${exchanges.length} exchanges, ${refused} refused`);
} finally {
  await rm(directory, { force: true, recursive: true });
}
