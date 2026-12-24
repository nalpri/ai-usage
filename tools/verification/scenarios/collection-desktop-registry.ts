import { type JsonValue, sha256 } from '../digest';
import { type Action, type Observation, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { ALL_SOURCES, allowing, asking, collecting, servedRevision, sourceStateIn, warningsIn } from './collections';
import { pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { MACHINE, machineFiles, PRICED_MODEL } from './synthetic';
import { claudeAnswer, claudeFile, claudeLines } from './synthetic-claude';
import {
  CLAUDE,
  COUNTED,
  day,
  FIRST,
  MOST,
  MOST_FILES,
  NO_BLANK,
  NOTES,
  OLDEST_NOTE,
  ONE_MORE,
  PROMPT,
  REGISTRY,
  SECOND,
  TITLED,
  TURN_BACK,
  WHILE_DISABLED,
  WHOLE,
} from './synthetic-desktop';

const SOURCE = 'claude.desktop-sessions';
const POLICY = '<home>/.config/ai-usage/config.json';

/** Five minutes after the action before it. */
const pass = (number: number): string => new Date(Date.UTC(2026, 6, 15, 10, number * 5)).toISOString();

/** Every action that looks at the registry, or would, in the order they happen. */
const LOOKS = [
  ...['absent', 'no directory', 'first', 'unchanged', 'later', 'disabled'],
  ...['enable', 'emptied', 'whole', 'turn back', 'most', 'too many'],
];
const byLook = <Value>(tell: (action: string) => Value) => Object.fromEntries(LOOKS.map((name) => [name, tell(name)]));

const SESSIONS = 'claude_desktop_sessions';
const TURNS = 'claude_desktop_turn_declarations';

const jsonOf = (value: JsonValue | undefined): JsonValue => valueAt(value ?? null, ['json']) ?? null;
/** One member of each item of a list. */
const membersOf = (list: JsonValue | undefined, member: string): JsonValue => {
  const items = jsonOf(list);
  return Array.isArray(items) ? items.map((item) => valueAt(item, [member]) ?? null) : null;
};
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
        'status_detail',
        'needs_action',
        'declared_at',
        'first_observed_at',
        'replied_at',
        'superseded_at',
        'superseded_by_key',
      ]),
    );

/** When a turn was told, answered and ended, by the minute. */
const answered = (key: string, declared: number, replied: number | null, superseded: number | null): Row => ({
  declaration_key: key,
  declared_at: day(declared),
  replied_at: replied === null ? null : day(replied),
  superseded_at: superseded === null ? null : day(superseded),
});
const answersIn = (observation: Observation, action: string, name: string): Row[] =>
  turnsIn(observation, action, name).map((row) => pick(row, Object.keys(answered('', 0, null, null))));

/** The name that the report has for a Session of Claude Code. */
const nameInReport = (observation: Observation, action: string, claudeSession: string): JsonValue => {
  const revision = servedRevision(observation, action);
  const rows = rowsOf(observation, action, 'served_report_rows').filter((row) => row.revision === revision);
  const served = rows.map((row) => jsonOf(row.row_json));
  const named = served.find((row) => valueAt(row, ['source', 'sourceSessionId']) === claudeSession);
  return valueAt(named ?? null, ['name']) ?? null;
};

const state = (outcome: string, more: Row = {}): Row => ({
  availability: 'detected',
  outcome,
  reason: 'none',
  sessions: '<absent>',
  ...more,
});
const leftOut = ({ clamped, rejected }: Readonly<Record<'clamped' | 'rejected', number>>): string[] => [
  'claudeDesktopSessions.oversized: 1',
  'claudeDesktopSessions.invalidJson: 1',
  'claudeDesktopSessions.unreadable: 1',
  `claudeDesktopSessions.clamped: ${clamped}`,
  `claudeDesktopSessions.rejectedFormat: ${rejected}`,
];
/** What is stored of a look: how many files it saw and read, and how whole it was. */
const coverage = (
  [seen, parsed]: readonly [number, number],
  { rejected = 0, truncated = 0, unsupported = 0 }: Readonly<Record<string, number>> = {},
): Row => ({ files_parsed: parsed, files_seen: seen, rejected, truncated, unsupported });

/** A turn of the Session that asks. It says each one of them when it was last active. */
const turnOf = (
  key: 'turn-1' | 'turn-2',
  {
    detail = key === 'turn-1' ? 'Waits.' : 'Took the first one.',
    needs = null,
    repliedAt = null,
    status = 'completed',
    supersededAt = null,
    supersededBy = null,
  }: Readonly<Record<string, string | null>> = {},
): Row => ({
  declaration_key: key,
  declared_at: key === 'turn-1' ? day(10) : day(30),
  first_observed_at: key === 'turn-1' ? pass(3) : pass(5),
  needs_action: needs,
  replied_at: repliedAt,
  status_category: status,
  status_detail: detail,
  superseded_at: supersededAt,
  superseded_by_key: supersededBy,
});
/** The first one is asked, answered, and followed by the second one. */
const ASKED = { needs: 'Which total is right?', status: 'blocked' };
const ANSWERED = turnOf('turn-1', { ...ASKED, repliedAt: day(25), supersededAt: day(30), supersededBy: 'turn-2' });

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
  'spawned_from_side_session',
  'spawned_from_task_id',
  'spawned_from_title',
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
const READY = `content:${sha256(JSON.stringify(['review_ready', NO_BLANK, 'Prêt 👋'])).slice(0, 32)}`;

/** The Sessions that the first look finds. */
const KNOWN = ['asking', 'child', 'counts', 'hand', 'long', 'named', 'odd', 'titled'];

/** Whether people read the same report after an action as after an earlier one, and whether the store has news. */
const reportBetween = (observation: Observation, before: string, after: string): Row => {
  const same = (tell: (action: string) => JsonValue): string =>
    Bun.deepEquals(tell(before), tell(after)) ? 'the same' : 'another';
  return {
    revision: same((action) => servedRevision(observation, action)),
    store: same((action) => rowsOf(observation, action, 'usage_store_metadata')),
  };
};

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
          json: NOTES.filter((_, index) => index !== OLDEST_NOTE),
        },
        source_branch: 'main',
        spawned_from_session_id: null,
        spawned_from_side_session: null,
        spawned_from_task_id: null,
        spawned_from_title: null,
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
        branch: 'é'.repeat(256),
        last_turn_report: 'r'.repeat(1000),
        needs_action: null,
        status_detail: 'd'.repeat(512),
        openSuggestions: Array.from({ length: 64 }, (_, index) => `open-${index}`),
        suggestions: Array.from({ length: 64 }, (_, index) => `task-${102 + index}`),
        title: 'é'.repeat(255),
        written_branches_json: { json: Array.from({ length: 64 }, (_, index) => `branch-${index}`) },
      },
      id: caseId('long-texts-are-cut'),
      project: (observation) => ({
        openSuggestions: membersOf(storedIn(observation, 'first').long?.open_suggestions_json, 'id'),
        ...said(observation, 'first', 'long', [
          'archived',
          'branch',
          'last_turn_report',
          'needs_action',
          'status_detail',
          'title',
          'written_branches_json',
        ]),
        suggestions: Object.keys(jsonOf(storedIn(observation, 'first').long?.resolved_suggestions_json) ?? {}).sort(),
      }),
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
        unsupported_reason: 'Unsupported field shape: branch, completedTurns, prs (+2).',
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
      expected: {
        completed_turns: null,
        declared_pull_requests_json: { json: [] },
        format: 'unsupported',
        latest_user_frame_at: null,
        resolved_suggestions_json: { json: {} },
        status_category: null,
        unsupported_reason: 'Unsupported field shape: interruptedAwaitingPerson, completedTurns, prs[0].prNumber (+4).',
      },
      id: caseId('number-that-counts-nothing'),
      project: (observation) =>
        said(observation, 'first', 'counts', [
          'completed_turns',
          'declared_pull_requests_json',
          'format',
          'latest_user_frame_at',
          'resolved_suggestions_json',
          'status_category',
          'unsupported_reason',
        ]),
    },
    {
      // Of a member that is there twice the last one counts, and a day that February does not have is one of March.
      expected: {
        completed_turns: 3,
        created_at: '1970-01-20T16:13:20.000Z',
        cwd: '/work/repository',
        last_activity_at: '2026-03-02T09:00:00.000Z',
        latest_user_frame_at: day(5),
        open_suggestions_json: {
          json: [{ createdAt: '2026-07-14T09:00:00.000Z', expiresAt: null, id: 'task-3', title: 'Reap', tldr: null }],
        },
        pullRequests: [43, 42],
        resolved_suggestions_json: { json: { 9: 'dismissed', done: 'dismissed' } },
        title: 'Before\0after',
        title_source: 'unknown',
      },
      id: caseId('shapes-that-are-read'),
      project: (observation) => ({
        ...said(observation, 'first', 'hand', [
          'completed_turns',
          'created_at',
          'cwd',
          'last_activity_at',
          'latest_user_frame_at',
          'open_suggestions_json',
          'resolved_suggestions_json',
          'title',
          'title_source',
        ]),
        pullRequests: membersOf(storedIn(observation, 'first').hand?.declared_pull_requests_json, 'number'),
      }),
    },
    {
      // One that is no longer there may only be out of the registry. Of too many files the last ones are not read.
      expected: {
        ...byLook(() => [...KNOWN, 'nameless', 'new', 'twice'].sort()),
        absent: [],
        disabled: KNOWN,
        first: KNOWN,
        later: KNOWN,
        'no directory': [],
        most: [...KNOWN, 'a', 'nameless', 'new', 'twice'].sort(),
        'too many': [...KNOWN, 'a', 'nameless', 'new', 'twice'].sort(),
        unchanged: KNOWN,
      },
      id: caseId('sessions-that-are-known'),
      project: (observation) => byLook((action) => Object.keys(storedIn(observation, action)).sort()),
    },
    {
      // The person answered before the next turn, which ended the first one, and wrote again after it. A turn keeps its
      // date and its first answer when it is told in other words, and when it comes back.
      expected: {
        enable: [ANSWERED, turnOf('turn-2', { repliedAt: day(45) })],
        first: [turnOf('turn-1', ASKED)],
        later: [ANSWERED, turnOf('turn-2')],
        'turn back': [
          turnOf('turn-1', {
            detail: 'Waits again.',
            needs: 'Which total, then?',
            repliedAt: day(25),
            status: 'blocked',
          }),
          turnOf('turn-2', {
            detail: 'Took the second one.',
            repliedAt: day(45),
            status: 'review_ready',
            supersededAt: day(60),
            supersededBy: 'turn-1',
          }),
        ],
        whole: [
          ANSWERED,
          turnOf('turn-2', { detail: 'Took the second one.', repliedAt: day(45), status: 'review_ready' }),
        ],
      },
      id: caseId('what-became-of-each-turn'),
      project: (observation) =>
        Object.fromEntries(
          ['enable', 'first', 'later', 'turn back', 'whole'].map((action) => [
            action,
            turnsIn(observation, action, 'asking'),
          ]),
        ),
    },
    {
      // One at the moment of a turn answers the turn before it, if there is any, and a later one the turn itself. When a
      // turn comes back, a message from before that still answers the one that it ends.
      expected: {
        named: [answered('turn-a', 10, null, 31), answered('turn-b', 31, 33, null)],
        titled: [answered('turn-x', 10, 34, 34), answered('turn-y', 34, null, null)],
        titledAgain: [answered('turn-x', 10, 34, null), answered('turn-y', 34, 51, 52)],
      },
      id: caseId('which-turn-a-message-answers'),
      project: (observation) => ({
        named: answersIn(observation, 'later', 'named'),
        titled: answersIn(observation, 'later', 'titled'),
        titledAgain: answersIn(observation, 'whole', 'titled'),
      }),
    },
    {
      expected: { file_modified_at: day(40), organization_directory: 'second', title: 'There' },
      id: caseId('session-in-two-places'),
      project: (observation) =>
        said(observation, 'enable', 'twice', ['file_modified_at', 'organization_directory', 'title']),
    },
    {
      // Either is enough: another text with the date from before, and another date with the same text.
      expected: {
        moved: {
          cli_session_id: 'cli-moved',
          file_modified_at: day(33),
          file_path: `${REGISTRY}/account/third/local_named.json`,
          organization_directory: 'third',
          prior_cli_session_ids_json: { json: ['cli-old', CLAUDE] },
          title: 'The last parser',
        },
        touched: { file_modified_at: day(52), last_imported_at: pass(10) },
      },
      id: caseId('file-that-was-written-again'),
      project: (observation) => ({
        moved: said(observation, 'whole', 'named', [
          'cli_session_id',
          'file_modified_at',
          'file_path',
          'organization_directory',
          'prior_cli_session_ids_json',
          'title',
        ]),
        touched: said(observation, 'whole', 'child', ['file_modified_at', 'last_imported_at']),
      }),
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
      // The other shape comes with a later look, as after an update of Desktop.
      expected: {
        archived: 0,
        file_modified_at: day(32),
        format: 'unsupported',
        last_turn_report: null,
        status_category: null,
        title: 'About long',
        turns: [{ status_category: 'completed', superseded_at: null }],
        unsupported_reason: 'Unsupported field shape: effort.',
      },
      id: caseId('known-session-of-an-unknown-shape'),
      project: (observation) => ({
        ...said(observation, 'later', 'long', [
          'archived',
          'file_modified_at',
          'format',
          'last_turn_report',
          'status_category',
          'title',
          'unsupported_reason',
        ]),
        turns: turnsIn(observation, 'later', 'long').map((row) => pick(row, ['status_category', 'superseded_at'])),
      }),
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
      // Claude Code gave it none, so the report had a part of its identity. Desktop goes on with it under another one.
      expected: {
        ...byLook(() => 'The other parser'),
        absent: 'claude 60000000',
        first: 'The parser',
        'no directory': 'claude 60000000',
        most: 'The last parser',
        'too many': 'The last parser',
        'turn back': 'The last parser',
        unchanged: 'The parser',
        whole: 'The last parser',
      },
      id: caseId('title-in-the-report'),
      project: (observation) => byLook((action) => nameInReport(observation, action, CLAUDE)),
    },
    {
      // The record has members of another shape. It is known all the same whom it names.
      // Only its title changes, in a file of the same place, size and date.
      expected: {
        ...byLook(() => 'About Counts'),
        absent: 'claude 70000000',
        first: 'About counts',
        'no directory': 'claude 70000000',
        unchanged: 'About counts',
      },
      id: caseId('title-from-an-unknown-shape'),
      project: (observation) => byLook((action) => nameInReport(observation, action, COUNTED)),
    },
    {
      expected: byLook(() => 'Native'),
      id: caseId('title-of-claude-code-stays'),
      project: (observation) => byLook((action) => nameInReport(observation, action, TITLED)),
    },
    {
      expected: {
        absent: state('not-run', { availability: 'not-detected', reason: 'input-missing' }),
        disabled: state('not-run', { reason: 'policy-disabled' }),
        emptied: state('success', { sessions: 0 }),
        enable: state('warning', { sessions: 12 }),
        first: state('warning', { sessions: 8 }),
        later: state('warning', { sessions: 8 }),
        most: state('warning', { sessions: 1 }),
        'no directory': state('failed', { reason: 'run-failed' }),
        'too many': state('warning', { sessions: 1 }),
        'turn back': state('success', { sessions: 4 }),
        unchanged: state('warning', { sessions: 8 }),
        whole: state('success', { sessions: 4 }),
      },
      id: caseId('source-states'),
      project: (observation) => byLook((action) => sourceStateIn(observation, action, SOURCE, ALL_SOURCES)),
    },
    {
      expected: {
        ...byLook(() => []),
        enable: leftOut({ clamped: 1, rejected: 1 }),
        first: leftOut({ clamped: 2, rejected: 2 }),
        later: leftOut({ clamped: 1, rejected: 2 }),
        most: ['claudeDesktopSessions.notRegularFile: 1', `claudeDesktopSessions.rejectedFormat: ${MOST_FILES - 2}`],
        'too many': [
          'claudeDesktopSessions.truncated: no number',
          'claudeDesktopSessions.notRegularFile: 1',
          `claudeDesktopSessions.rejectedFormat: ${MOST_FILES - 2}`,
        ],
        unchanged: leftOut({ clamped: 2, rejected: 2 }),
      },
      id: caseId('what-was-left-out-is-said'),
      project: (observation) => byLook((action) => warningsIn(observation, action, SOURCE, ALL_SOURCES)),
    },
    {
      // A look that failed is known not to be whole, and one that never began leaves what the last one said.
      expected: {
        absent: null,
        disabled: coverage([13, 5], { rejected: 5, unsupported: 3 }),
        emptied: coverage([0, 0]),
        enable: coverage([16, 9], { rejected: 4, unsupported: 3 }),
        first: coverage([13, 6], { rejected: 5, unsupported: 2 }),
        later: coverage([13, 5], { rejected: 5, unsupported: 3 }),
        most: coverage([MOST_FILES, 1], { rejected: MOST_FILES - 1 }),
        'no directory': coverage([0, 0], { truncated: 1 }),
        'too many': coverage([MOST_FILES, 1], { rejected: MOST_FILES - 1, truncated: 1 }),
        'turn back': coverage([4, 4]),
        unchanged: coverage([13, 6], { rejected: 5, unsupported: 2 }),
        whole: coverage([4, 4]),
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
        const turns = ['first', 'unchanged'].map((action) => rowsOf(observation, action, TURNS));
        return {
          columns: [...new Set(changed)],
          ...reportBetween(observation, 'first', 'unchanged'),
          turns: Bun.deepEquals(turns[0], turns[1]) ? 'the same' : 'others',
        };
      },
    },
    {
      // A report tells nothing of it.
      expected: { revision: 'the same', store: 'the same' },
      id: caseId('turn-makes-no-other-report'),
      project: (observation) => reportBetween(observation, 'whole', 'turn back'),
    },
    {
      // Neither to whoever runs it, nor in telemetry, a log or any other file.
      expected: [],
      id: caseId('what-a-suggestion-starts-with-is-not-repeated'),
      project: ({ actions }) =>
        actions.flatMap(({ betrays = [], name }) => betrays.map((where) => ({ action: name, where }))),
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  confidential: [PROMPT],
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
      ...claudeFile(
        `${TITLED}.jsonl`,
        claudeLines([
          claudeAnswer(TITLED, { at: day(1), id: 'two', model: PRICED_MODEL, usage: { input: 200, output: 20 } }),
          { aiTitle: 'Native', sessionId: TITLED, timestamp: day(1), type: 'ai-title' },
        ]),
        day(1),
      ),
      ...claudeFile(
        `${COUNTED}.jsonl`,
        claudeLines([
          claudeAnswer(COUNTED, { at: day(1), id: 'three', model: PRICED_MODEL, usage: { input: 300, output: 30 } }),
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
    await write(WHOLE);
    await look('whole');
    await write(TURN_BACK);
    await look('turn back');
    await remove(Object.keys(WHOLE));
    await write(MOST);
    await look('most');
    await write(ONE_MORE);
    await look('too many');
  },
};
