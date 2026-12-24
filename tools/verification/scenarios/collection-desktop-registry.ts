import { type JsonValue, sha256 } from '../digest';
import { type Action, type Observation, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import { ALL_SOURCES, allowing, asking, collecting, servedRevision, sourceStateIn, warningsIn } from './collections';
import { pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { MACHINE, machineFiles, PRICED_MODEL } from './synthetic';
import { claudeAnswer, claudeFile, claudeLines } from './synthetic-claude';

const SOURCE = 'claude.desktop-sessions';
const REGISTRY = '.config/Claude/claude-code-sessions';
const POLICY = '<home>/.config/ai-usage/config.json';

/** Five minutes after the action before it. */
const pass = (number: number): string => new Date(Date.UTC(2026, 6, 15, 10, number * 5)).toISOString();
/** A minute of the day before, as Desktop writes it. */
const at = (minute: number): number => Date.UTC(2026, 6, 14, 9, minute);
const day = (minute: number): string => new Date(at(minute)).toISOString();

/** The Session of Claude Code behind one of Desktop. */
const CLAUDE = '60000000-0000-4000-8000-000000000001';

type Members = Readonly<Record<string, JsonValue>>;

/** What every record of a Session says. */
const session = (name: string, members: Members = {}): Members => ({
  cliSessionId: `cli-${name}`,
  createdAt: at(0),
  cwd: '/work/repository',
  isArchived: false,
  lastActivityAt: at(10),
  sessionId: `local_${name}`,
  title: `About ${name}`,
  ...members,
});

interface Turn {
  readonly detail: string;
  readonly id?: string;
  readonly needs?: string;
  readonly status: 'blocked' | 'completed' | 'review_ready';
}

const turn = ({ detail, id, needs = '', status }: Turn): Members => ({
  postTurnSummary: {
    needs_action: needs,
    status_category: status,
    status_detail: detail,
    ...(id === undefined ? {} : { summarizes_uuid: id }),
  },
});

const written = (members: Members | string, modifiedAt: string, place: string): Fixture['files'] => ({
  [`${REGISTRY}/${place}`]: {
    content: typeof members === 'string' ? members : JSON.stringify(members),
    modifiedAt,
  },
});
const file = (members: Members, minute: number, directory = 'account/organization'): Fixture['files'] =>
  written(members, day(minute), `${directory}/${members.sessionId}.json`);

/** When the notes on the work of another Session were written, in the order of the file. One more than are kept. */
const NOTE_MINUTES = [5, 13, 0, ...Array.from({ length: 18 }, (_, index) => index + 20)];
const noteOf = (minute: number): Members => ({
  at: day(minute),
  report: `Note of ${minute}`,
  sessionId: 'local_child',
  title: 'About child',
});

const ASKING: Members = {
  backgroundTaskSuggestions: [
    { createdAt: at(4), expiresAt: at(400), id: 'task-1', prompt: 'Never stored', title: 'Rake', tldr: 'The leaves' },
    { id: 'task-2', title: 'Sow' },
  ],
  branch: 'feat/total',
  completedTurns: 3,
  effort: 'high',
  interruptedAwaitingPerson: null,
  lastAssistantUuid: 'turn-1',
  lastTurnReport: 'Changed the total.',
  latestUserFrameAt: at(8),
  model: 'claude-opus-4-6',
  originCwd: '/work',
  priorCliSessionIds: ['cli-before'],
  prs: [
    {
      baseRef: 'main',
      branch: 'feat/total',
      host: 'github.com',
      own: true,
      prNumber: 42,
      repo: 'synthetic/repository',
      state: 'OPEN',
      url: 'https://github.com/synthetic/repository/pull/42',
    },
    { host: 'github.com', prNumber: 43, repo: 'synthetic/other', state: 'MERGED' },
  ],
  resolvedBackgroundTaskSuggestions: { done: 'started_notified', 9: 'dismissed', 10: 'dismissed' },
  sideSessionNotes: NOTE_MINUTES.map((minute) => ({ ...noteOf(minute), at: at(minute), batch: 1 })),
  sourceBranch: 'main',
  titleSource: 'auto',
  turnWrapUp: { description: 'Two totals are possible.' },
  worktreePath: '/work/.trees/total',
  writtenBranches: ['feat/total', 'feat/sum'],
};

const FIRST: Fixture['files'] = {
  ...file(
    session('asking', {
      ...ASKING,
      ...turn({ detail: 'Waits.', id: 'turn-1', needs: 'Which total is right?', status: 'blocked' }),
    }),
    10,
  ),
  ...file(
    session('child', {
      spawnedFrom: { sessionId: 'local_asking', sideSession: true, taskId: 'task-0', title: 'About asking' },
      titleSource: 'tool',
      ...turn({ detail: 'Ready.', status: 'review_ready' }),
    }),
    11,
  ),
  ...file(session('named', { cliSessionId: CLAUDE, title: ' The parser\n' }), 12, 'account/second'),
  // Its texts are longer than what is kept of them.
  ...file(
    session('long', {
      isArchived: true,
      lastTurnReport: 'r'.repeat(1001),
      title: `${'t'.repeat(255)}😀`,
      ...turn({ detail: 'd'.repeat(513), needs: ' ', status: 'completed' }),
    }),
    13,
  ),
  // Four of its members have another shape. A name that is too long is one, since half of it would name another branch.
  ...file(
    session('odd', {
      branch: 'b'.repeat(257),
      effort: 7,
      model: {},
      prs: 'none',
      ...turn({ detail: 'x', status: 'blocked' }),
    }),
    14,
  ),
  ...file(session('nameless', { cwd: ' ' }), 15),
  ...written('{"sessionId":', day(16), 'account/organization/local_cut.json'),
  ...written(
    `${JSON.stringify(session('large'))}${' '.repeat(256 * 1024)}`,
    day(17),
    'account/organization/local_large.json',
  ),
  // Desktop keeps other files there, and none of them is a Session.
  ...written(session('elsewhere'), day(18), 'account/organization/notes.json'),
  ...written(session('elsewhere'), day(18), 'account/local_elsewhere.json'),
  ...written(session('elsewhere'), day(18), 'account/organization/deeper/local_elsewhere.json'),
};

const SECOND: Fixture['files'] = {
  ...file(
    session('asking', {
      ...ASKING,
      completedTurns: 4,
      lastActivityAt: at(30),
      latestUserFrameAt: at(25),
      ...turn({ detail: 'Took the first one.', id: 'turn-2', status: 'completed' }),
    }),
    30,
  ),
  ...file(session('named', { cliSessionId: CLAUDE, title: 'The other parser' }), 31, 'account/second'),
  ...file(session('nameless'), 32),
  // It says nothing of its last turn any more.
  ...file(session('child', { lastActivityAt: at(33) }), 33),
};

/** The person wrote again, and the Session did not answer yet. */
const WHILE_DISABLED: Fixture['files'] = {
  ...file(
    session('asking', {
      ...ASKING,
      completedTurns: 4,
      lastActivityAt: at(30),
      latestUserFrameAt: at(45),
      ...turn({ detail: 'Took the first one.', id: 'turn-2', status: 'completed' }),
    }),
    45,
  ),
  ...file(session('new', turn({ detail: 'Done.', status: 'completed' })), 40),
};

/** So many that they are not all looked at. */
const MOST_FILES = 2000;
const TOO_MANY: Fixture['files'] = Object.assign(
  {},
  ...Array.from({ length: MOST_FILES + 1 }, (_, index) =>
    written('[]', day(50), `account/organization/local_${String(index).padStart(4, '0')}.json`),
  ),
);

/** Every action that looks at the registry, or would, in the order they happen. */
const LOOKS = ['absent', 'no directory', 'first', 'unchanged', 'later', 'disabled', 'enable', 'emptied', 'too many'];
const byLook = <Value>(tell: (action: string) => Value) => Object.fromEntries(LOOKS.map((name) => [name, tell(name)]));

const SESSIONS = 'claude_desktop_sessions';
const TURNS = 'claude_desktop_turn_declarations';

const jsonOf = (value: JsonValue | undefined): JsonValue => valueAt(value ?? null, ['json']) ?? null;
const nameOf = (identity: JsonValue | undefined): string => String(identity).replace('local_', '');
/** The Sessions as an action left them, by the names of this scenario. */
const storedIn = (observation: Observation, action: string): Readonly<Record<string, Row>> =>
  Object.fromEntries(rowsOf(observation, action, SESSIONS).map((row) => [nameOf(row.desktop_session_id), row]));

const said = (observation: Observation, action: string, name: string, columns: readonly string[]): Row =>
  pick(storedIn(observation, action)[name] ?? {}, columns);

/** What a Session said of its turns, from the first one, and what became of each. */
const turnsIn = (observation: Observation, action: string, name: string): Row[] =>
  rowsOf(observation, action, TURNS)
    .filter(({ desktop_session_id }) => nameOf(desktop_session_id) === name)
    .map((row) =>
      pick(row, [
        'declaration_key',
        'status_category',
        'needs_action',
        'declared_at',
        'first_observed_at',
        'replied_at',
        'superseded_at',
        'superseded_by_key',
      ]),
    );

/** The name that the report has for the Session of Claude Code. */
const nameInReport = (observation: Observation, action: string): JsonValue => {
  const revision = servedRevision(observation, action);
  const row = rowsOf(observation, action, 'served_report_rows').find((served) => served.revision === revision);
  return valueAt(jsonOf(row?.row_json), ['name']) ?? null;
};

const state = (outcome: string, more: Row = {}): Row => ({
  availability: 'detected',
  outcome,
  reason: 'none',
  sessions: '<absent>',
  ...more,
});
const LEFT_OUT = [
  'claudeDesktopSessions.oversized: 1',
  'claudeDesktopSessions.invalidJson: 1',
  'claudeDesktopSessions.clamped: 2',
];
/** What is stored of a look: how many files it saw and read, and how whole it was. */
const coverage = (
  [seen, parsed]: readonly [number, number],
  { rejected = 0, truncated = 0, unsupported = 0 }: Readonly<Record<string, number>> = {},
): Row => ({ files_parsed: parsed, files_seen: seen, rejected, truncated, unsupported });

/** A turn of the Session that asks. It says each one of them when it was last active. */
const turnOf = (
  key: 'turn-1' | 'turn-2',
  { needs = null, repliedAt = null, status, supersededBy = null }: Readonly<Record<string, string | null>>,
): Row => ({
  declaration_key: key,
  declared_at: key === 'turn-1' ? day(10) : day(30),
  first_observed_at: key === 'turn-1' ? pass(3) : pass(5),
  needs_action: needs,
  replied_at: repliedAt,
  status_category: status ?? null,
  superseded_at: supersededBy === null ? null : day(30),
  superseded_by_key: supersededBy,
});

/** All that is stored of a Session but its number, its digest and when it was stored. */
const WHAT_IT_SAYS = [
  'account_directory',
  'archived',
  'branch',
  'cli_session_id',
  'completed_turns',
  'created_at',
  'cwd',
  'declared_pull_requests_json',
  'effort',
  'file_modified_at',
  'file_path',
  'format',
  'last_activity_at',
  'last_turn_report',
  'latest_user_frame_at',
  'machine_id',
  'model',
  'needs_action',
  'open_suggestions_json',
  'organization_directory',
  'origin_cwd',
  'prior_cli_session_ids_json',
  'resolved_suggestions_json',
  'side_session_notes_json',
  'source_branch',
  'spawned_from_session_id',
  'status_category',
  'status_detail',
  'summarizes_uuid',
  'title',
  'title_source',
  'unsupported_reason',
  'worktree_path',
  'wrap_up_description',
  'written_branches_json',
];

/** What names a turn that Desktop gave no identity: a digest of its status, its need and its text. */
const READY = `content:${sha256(JSON.stringify(['review_ready', null, 'Ready.'])).slice(0, 32)}`;

const caseId = (name: string): string => `collection.desktop-registry/${name}`;

export const collectionDesktopRegistry: Scenario = {
  cases: [
    ...sharedCases('collection.desktop-registry', {
      // Nothing is there to read, what is there cannot be read, and nobody may ask for a source that is disabled.
      endings: ['absent', 'no directory', 'disabled'].map((action) => ({
        action,
        ending: 'exited 1',
        process: 'command',
      })),
      files: [
        {
          action: 'disable',
          change: 'added',
          content: { sourcePolicies: { [SOURCE]: { enabled: false } } },
          kind: 'file',
          mode: '600',
          path: POLICY,
        },
        { action: 'enable', change: 'modified', content: {}, kind: 'file', mode: '600', path: POLICY },
      ],
    }),
    {
      // What a suggestion would be started with is not among it, and of too many notes the oldest is left out.
      expected: {
        account_directory: 'account',
        archived: 0,
        branch: 'feat/total',
        cli_session_id: 'cli-asking',
        completed_turns: 3,
        created_at: day(0),
        cwd: '/work/repository',
        declared_pull_requests_json: {
          json: [
            {
              baseRef: 'main',
              branch: 'feat/total',
              host: 'github.com',
              number: 42,
              own: true,
              repository: 'synthetic/repository',
              state: 'OPEN',
              url: 'https://github.com/synthetic/repository/pull/42',
            },
            {
              baseRef: null,
              branch: null,
              host: 'github.com',
              number: 43,
              own: null,
              repository: 'synthetic/other',
              state: 'MERGED',
              url: null,
            },
          ],
        },
        effort: 'high',
        file_modified_at: day(10),
        file_path: `${REGISTRY}/account/organization/local_asking.json`,
        format: 'claude-desktop-session-v1',
        last_activity_at: day(10),
        last_turn_report: 'Changed the total.',
        latest_user_frame_at: day(8),
        machine_id: MACHINE.id,
        model: 'claude-opus-4-6',
        needs_action: 'Which total is right?',
        open_suggestions_json: {
          json: [
            { createdAt: day(4), expiresAt: day(400), id: 'task-1', title: 'Rake', tldr: 'The leaves' },
            { createdAt: null, expiresAt: null, id: 'task-2', title: 'Sow', tldr: null },
          ],
        },
        organization_directory: 'organization',
        origin_cwd: '/work',
        prior_cli_session_ids_json: { json: ['cli-before'] },
        resolved_suggestions_json: { json: { 10: 'dismissed', 9: 'dismissed', done: 'started_notified' } },
        side_session_notes_json: {
          json: NOTE_MINUTES.filter((minute) => minute !== 0).map(noteOf),
        },
        source_branch: 'main',
        spawned_from_session_id: null,
        status_category: 'blocked',
        status_detail: 'Waits.',
        summarizes_uuid: 'turn-1',
        title: 'About asking',
        title_source: 'auto',
        unsupported_reason: null,
        worktree_path: '/work/.trees/total',
        wrap_up_description: 'Two totals are possible.',
        written_branches_json: { json: ['feat/total', 'feat/sum'] },
      },
      id: caseId('what-a-session-says'),
      project: (observation) => said(observation, 'first', 'asking', WHAT_IT_SAYS),
    },
    {
      expected: {
        spawned_from_session_id: 'local_asking',
        spawned_from_side_session: 1,
        spawned_from_task_id: 'task-0',
        spawned_from_title: 'About asking',
        title_source: 'tool',
      },
      id: caseId('who-started-a-session'),
      project: (observation) =>
        said(observation, 'first', 'child', [
          'spawned_from_session_id',
          'spawned_from_side_session',
          'spawned_from_task_id',
          'spawned_from_title',
          'title_source',
        ]),
    },
    {
      // No half of a letter is left at the end.
      expected: {
        archived: 1,
        last_turn_report: 'r'.repeat(1000),
        needs_action: null,
        status_detail: 'd'.repeat(512),
        title: 't'.repeat(255),
      },
      id: caseId('long-texts-are-cut'),
      project: (observation) =>
        said(observation, 'first', 'long', ['archived', 'last_turn_report', 'needs_action', 'status_detail', 'title']),
    },
    {
      // It is still known that there is this Session, and of the members it names three.
      expected: {
        branch: null,
        cli_session_id: 'cli-odd',
        declared_pull_requests_json: { json: [] },
        effort: null,
        format: 'unsupported',
        status_category: null,
        title: 'About odd',
        unsupported_reason: 'Unsupported field shape: branch, prs, effort (+1).',
      },
      id: caseId('member-of-an-unknown-shape'),
      project: (observation) =>
        said(observation, 'first', 'odd', [
          'branch',
          'cli_session_id',
          'declared_pull_requests_json',
          'effort',
          'format',
          'status_category',
          'title',
          'unsupported_reason',
        ]),
    },
    {
      // One that is no longer there may only be out of the registry.
      expected: {
        absent: [],
        disabled: ['asking', 'child', 'long', 'named', 'nameless', 'odd'],
        emptied: ['asking', 'child', 'long', 'named', 'nameless', 'new', 'odd'],
        enable: ['asking', 'child', 'long', 'named', 'nameless', 'new', 'odd'],
        first: ['asking', 'child', 'long', 'named', 'odd'],
        later: ['asking', 'child', 'long', 'named', 'nameless', 'odd'],
        'no directory': [],
        'too many': ['asking', 'child', 'long', 'named', 'nameless', 'new', 'odd'],
        unchanged: ['asking', 'child', 'long', 'named', 'odd'],
      },
      id: caseId('sessions-that-are-known'),
      project: (observation) => byLook((action) => Object.keys(storedIn(observation, action)).sort()),
    },
    {
      // The person answered before the next turn, which ended the first one, and wrote again after it.
      expected: {
        enable: [
          turnOf('turn-1', {
            needs: 'Which total is right?',
            repliedAt: day(25),
            status: 'blocked',
            supersededBy: 'turn-2',
          }),
          turnOf('turn-2', { repliedAt: day(45), status: 'completed' }),
        ],
        first: [turnOf('turn-1', { needs: 'Which total is right?', status: 'blocked' })],
        later: [
          turnOf('turn-1', {
            needs: 'Which total is right?',
            repliedAt: day(25),
            status: 'blocked',
            supersededBy: 'turn-2',
          }),
          turnOf('turn-2', { status: 'completed' }),
        ],
      },
      id: caseId('what-became-of-each-turn'),
      project: (observation) =>
        Object.fromEntries(
          ['enable', 'first', 'later'].map((action) => [action, turnsIn(observation, action, 'asking')]),
        ),
    },
    {
      expected: {
        completed_turns: 4,
        file_modified_at: day(30),
        first_imported_at: pass(3),
        last_activity_at: day(30),
        last_imported_at: pass(5),
        latest_user_frame_at: day(25),
        needs_action: null,
        status_category: 'completed',
        status_detail: 'Took the first one.',
        summarizes_uuid: 'turn-2',
      },
      id: caseId('session-that-went-on'),
      project: (observation) =>
        said(observation, 'later', 'asking', [
          'completed_turns',
          'file_modified_at',
          'first_imported_at',
          'last_activity_at',
          'last_imported_at',
          'latest_user_frame_at',
          'needs_action',
          'status_category',
          'status_detail',
          'summarizes_uuid',
        ]),
    },
    {
      // Without an identity a turn is known by what it says, and stays when the Session says nothing any more.
      expected: { now: { status_category: null }, turns: [{ declaration_key: READY, superseded_at: null }] },
      id: caseId('turn-that-is-no-longer-told'),
      project: (observation) => ({
        now: said(observation, 'later', 'child', ['status_category']),
        turns: turnsIn(observation, 'later', 'child').map((row) => pick(row, ['declaration_key', 'superseded_at'])),
      }),
    },
    {
      // Claude Code gave it none, so the report had a part of its identity.
      expected: {
        ...byLook(() => 'The other parser'),
        absent: 'claude 60000000',
        first: 'The parser',
        'no directory': 'claude 60000000',
        unchanged: 'The parser',
      },
      id: caseId('title-in-the-report'),
      project: (observation) => byLook((action) => nameInReport(observation, action)),
    },
    {
      expected: {
        absent: state('not-run', { availability: 'not-detected', reason: 'input-missing' }),
        disabled: state('not-run', { reason: 'policy-disabled' }),
        emptied: state('success', { sessions: 0 }),
        enable: state('warning', { sessions: 7 }),
        first: state('warning', { sessions: 5 }),
        later: state('warning', { sessions: 6 }),
        'no directory': state('failed', { reason: 'run-failed' }),
        'too many': state('warning', { sessions: 0 }),
        unchanged: state('warning', { sessions: 5 }),
      },
      id: caseId('source-states'),
      project: (observation) => byLook((action) => sourceStateIn(observation, action, SOURCE, ALL_SOURCES)),
    },
    {
      expected: {
        ...byLook(() => []),
        enable: LEFT_OUT,
        first: [...LEFT_OUT, 'claudeDesktopSessions.rejectedFormat: 1'],
        later: LEFT_OUT,
        'too many': [
          'claudeDesktopSessions.truncated: no number',
          `claudeDesktopSessions.rejectedFormat: ${MOST_FILES}`,
        ],
        unchanged: [...LEFT_OUT, 'claudeDesktopSessions.rejectedFormat: 1'],
      },
      id: caseId('what-was-left-out-is-said'),
      project: (observation) => byLook((action) => warningsIn(observation, action, SOURCE, ALL_SOURCES)),
    },
    {
      // A look that failed is known not to be whole, and one that never began leaves what the last one said.
      expected: {
        absent: null,
        disabled: coverage([8, 5], { rejected: 2, unsupported: 1 }),
        emptied: coverage([0, 0]),
        enable: coverage([9, 6], { rejected: 2, unsupported: 1 }),
        first: coverage([8, 4], { rejected: 3, unsupported: 1 }),
        later: coverage([8, 5], { rejected: 2, unsupported: 1 }),
        'no directory': coverage([0, 0], { truncated: 1 }),
        'too many': coverage([MOST_FILES, 0], { rejected: MOST_FILES, truncated: 1 }),
        unchanged: coverage([8, 4], { rejected: 3, unsupported: 1 }),
      },
      id: caseId('how-much-was-read'),
      project: (observation) =>
        byLook((action) => {
          const [row] = rowsOf(observation, action, 'claude_desktop_collection_state');
          return row === undefined ? null : pick(row, Object.keys(coverage([0, 0])));
        }),
    },
    {
      // Only when it was seen last moves. The store has nothing new to tell, and people read the same revision.
      expected: { columns: ['observed_at'], revision: 'the same', store: 'the same', turns: 'the same' },
      id: caseId('unchanged-registry-says-nothing-new'),
      project: (observation) => {
        const [before, after] = ['first', 'unchanged'].map((action) => storedIn(observation, action));
        const changed = Object.entries(after ?? {}).flatMap(([name, row]) =>
          Object.keys(row).filter((column) => !Bun.deepEquals(row[column], before?.[name]?.[column])),
        );
        const same = (tell: (action: string) => JsonValue): string =>
          Bun.deepEquals(tell('first'), tell('unchanged')) ? 'the same' : 'another';
        return {
          columns: [...new Set(changed)],
          revision: same((action) => servedRevision(observation, action)),
          store: same((action) => rowsOf(observation, action, 'usage_store_metadata')),
          turns: same((action) => rowsOf(observation, action, TURNS)),
        };
      },
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: {
    files: {
      ...machineFiles,
      // Nobody asked anything in it.
      ...claudeFile(
        `${CLAUDE}.jsonl`,
        claudeLines([
          claudeAnswer(CLAUDE, { at: day(1), id: 'one', model: PRICED_MODEL, usage: { input: 100, output: 10 } }),
        ]),
        day(1),
      ),
    },
    id: 'collection.desktop-registry',
    tools: {},
    version: 1,
  },
  id: 'collection.desktop-registry',
  perform: async ({ play, remove, write }) => {
    // How many actions there were. Each comes five minutes after the last one.
    let done = 0;
    const next = async (name: string, action: (sequence: number) => Action): Promise<void> => {
      const time = pass(done);
      done += 1;
      await play(name, action(done), time);
    };
    const look = (name: string) =>
      next(name, (sequence) => asking(sequence, { command: 'run-source', sourceId: SOURCE }));
    const allow = (name: string, enabled: boolean) => next(name, (sequence) => allowing(sequence, SOURCE, enabled));

    await next('before', (sequence) => collecting(sequence, 'claude'));
    await look('absent');
    await write({ [REGISTRY]: { content: 'no directory' } });
    await look('no directory');
    await remove([REGISTRY]);
    await write(FIRST);
    await look('first');
    await look('unchanged');
    await write(SECOND);
    await look('later');
    await allow('disable', false);
    await write(WHILE_DISABLED);
    await look('disabled');
    // It looks at once.
    await allow('enable', true);
    await remove([...Object.keys(FIRST), ...Object.keys(WHILE_DISABLED)]);
    await look('emptied');
    await write(TOO_MANY);
    await look('too many');
  },
};
