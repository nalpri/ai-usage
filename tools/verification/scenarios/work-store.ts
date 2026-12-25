import type { JsonValue } from '../digest';
import { storeAfter } from './recorded-store';
import { MACHINE } from './synthetic';
import { insert } from './synthetic-database';

type Cell = number | string | null;
type Cells = Readonly<Record<string, Cell>>;

const numbered = (family: number, number: number): string =>
  `${family}0000000-0000-4000-8000-${String(number).padStart(12, '0')}`;

/** A moment of July 2026. */
export const july = (day: number, time = '09:00'): string =>
  new Date(`2026-07-${String(day).padStart(2, '0')}T${time}:00.000Z`).toISOString();

export const taskId = (number: number): string => numbered(7, number);
export const REPOSITORY = 'github.com/example/shop';
export const pullKey = (number: number): string => `${REPOSITORY}#${number}`;
export const issueKey = (key: string): string => `jira:default/${key}`;
export const branchKey = (name: string): string => `branch:${REPOSITORY}@${name}`;
export const sessionId = (number: number): string => numbered(5, number);
export const sessionKey = (harness: string, number: number): string =>
  `session:${MACHINE.id}/${harness}/${sessionId(number)}`;

type LinkKind = 'branch' | 'jira-issue' | 'pull-request' | 'session';
const KINDS: readonly (readonly [string, LinkKind])[] = [
  ['jira:', 'jira-issue'],
  ['session:', 'session'],
  ['branch:', 'branch'],
];
const kindOf = (key: string): LinkKind => KINDS.find(([start]) => key.startsWith(start))?.[1] ?? 'pull-request';

interface TaskLink {
  readonly detachedAt?: string;
  readonly key: string;
  readonly provenance?: 'declared' | 'user';
}

export interface Task {
  /** Columns of the task that are not as they are by default. */
  readonly change?: Cells;
  readonly createdAt?: string;
  /** What happened to it, without what every event says. One that is a text is stored as it is. */
  readonly events?: readonly (string | { readonly [key: string]: JsonValue })[];
  readonly links?: readonly (string | TaskLink)[];
  readonly number: number;
  readonly title: string;
}

/** Somebody follows these, and nobody ever wrote anything about them. */
export const task = ({ change = {}, createdAt = july(12), events = [], links = [], number, title }: Task): string[] => {
  const threadId = taskId(number);
  return [
    insert('work_threads', {
      created_at: createdAt,
      done_at: null,
      done_reason: null,
      follow_revision: 1,
      follow_state: 'following',
      intent: null,
      last_activity_at: createdAt,
      machine_id: MACHINE.id,
      note: null,
      objective: null,
      origin: 'user',
      origin_key: null,
      project_label: null,
      thread_id: threadId,
      title,
      updated_at: createdAt,
      waiting_for: null,
      waiting_on_json: null,
      ...change,
    }),
    ...links
      .map((link): TaskLink => (typeof link === 'string' ? { key: link } : link))
      .map(({ detachedAt = null, key, provenance = 'declared' }, index) =>
        insert('work_thread_links', {
          created_at: createdAt,
          detached_at: detachedAt,
          kind: kindOf(key),
          link_id: numbered(8, number * 100 + index),
          link_key: key,
          provenance,
          thread_id: threadId,
        }),
      ),
    ...[{ at: createdAt, kind: 'created' }, ...events].map((event, index) => {
      const eventId = numbered(9, number * 100 + index);
      return insert('work_thread_events', {
        at: typeof event === 'string' ? createdAt : String(event.at),
        event_id: eventId,
        event_json: typeof event === 'string' ? event : JSON.stringify({ eventId, threadId, ...event }),
        thread_id: threadId,
      });
    }),
  ];
};

/** What GitHub said of an open request of ours that nothing keeps from being merged. */
export const pull = (number: number, change: Cells = {}): string =>
  insert('pull_request_observations', {
    account_label: 'synthetic-owner',
    base_ref: 'main',
    checks_rollup: 'success',
    closed_at: null,
    created_at: july(10),
    cross_repository: 0,
    discovery_role: 'author',
    draft: 0,
    head_ref: `change-${number}`,
    history: '{"complete":true,"items":[]}',
    host: 'github.com',
    machine_id: MACHINE.id,
    merge_state_status: 'CLEAN',
    mergeable: 'MERGEABLE',
    merged_at: null,
    number,
    observed_at: july(15, '09:30'),
    outcome: 'observed',
    outcome_message: null,
    repository: 'example/shop',
    review_decision: null,
    state: 'OPEN',
    title: `Change ${number}`,
    unresolved_review_threads: 0,
    updated_at: july(14),
    url: `https://${REPOSITORY}/pull/${number}`,
    ...change,
  });

/** A read that came to nothing says nothing of what it wanted to read. */
export const failedPull = (number: number, change: Cells): string =>
  pull(number, {
    account_label: null,
    base_ref: null,
    checks_rollup: null,
    created_at: null,
    discovery_role: null,
    draft: null,
    head_ref: null,
    history: null,
    merge_state_status: null,
    mergeable: null,
    state: null,
    title: null,
    unresolved_review_threads: null,
    updated_at: null,
    url: null,
    ...change,
  });

export const issue = (key: string, change: Cells = {}): string =>
  insert('jira_issue_observations', {
    assignee_label: 'Synthetic Owner',
    comment_count: 0,
    comments_json: '[]',
    handed_off: null,
    issue_key: key,
    machine_id: MACHINE.id,
    observed_at: july(15, '09:20'),
    outcome: 'observed',
    outcome_message: null,
    parent_key: null,
    sprint: null,
    status: 'In Progress',
    status_category: 'in-progress',
    summary: `Ticket ${key}`,
    updated_at: july(13),
    url: null,
    ...change,
  });

/** A checkout that holds nothing of its own. */
export const checkout = (path: string, change: Cells = {}): string =>
  insert('checkout_status_observations', {
    ahead: 0,
    behind: 0,
    branch: 'main',
    checkout_path: path,
    counts_changed_at: null,
    dirty: 0,
    head_sha: 'a'.repeat(40),
    last_commit_at: july(12),
    machine_id: MACHINE.id,
    modified_count: 0,
    observed_at: july(15, '09:40'),
    outcome: 'observed',
    staged_count: 0,
    untracked_count: 0,
    upstream: 'origin/main',
    ...change,
  });

export const failedCheckout = (path: string, change: Cells): string =>
  checkout(path, {
    ahead: null,
    behind: null,
    branch: null,
    dirty: null,
    head_sha: null,
    last_commit_at: null,
    modified_count: null,
    staged_count: null,
    untracked_count: null,
    upstream: null,
    ...change,
  });

/** One look of a source at everything it reads. */
export const sourceRun = (source: string, change: Cells = {}): string =>
  insert('work_fact_run_state', {
    disabled: 0,
    failed: 0,
    machine_id: MACHINE.id,
    message: null,
    observed: 1,
    outcome_code: null,
    ran_at: july(15, '09:40'),
    source_id: source,
    ...change,
  });

const assigned = (cells: Cells): string =>
  Object.entries(cells)
    .map(([column, value]) => `${column} = ${typeof value === 'string' ? `'${value}'` : value}`)
    .join(', ');

export interface ServedSession {
  /** Columns of the row that are not those of the recorded one. */
  readonly change?: Cells;
  readonly endedAt: string;
  readonly harness?: 'claude' | 'codex';
  readonly number: number;
  /** What its source said of it, by the path in the row. */
  readonly source?: Readonly<Record<string, Cell>>;
  readonly startedAt: string;
  readonly title: string;
}

const LABELS = { claude: 'Claude Code', codex: 'Codex' } as const;

/** A copy of the one recorded Session in the report that is served, which another tool may have told and another day. */
export const served = ({
  change = {},
  endedAt,
  harness = 'codex',
  number,
  source = {},
  startedAt,
  title,
}: ServedSession): string[] => {
  const id = sessionId(number);
  const told = {
    '$.date': startedAt,
    '$.endDate': endedAt,
    '$.harness': LABELS[harness],
    '$.sessionLabel': title,
    '$.source.harnessKey': harness,
    '$.source.rootSourceSessionId': id,
    '$.source.sourceSessionId': id,
    ...source,
  };
  const paths = Object.entries(told)
    .map(([path, value]) => `, '${path}', ${typeof value === 'string' ? `'${value}'` : value}`)
    .join('');
  return [
    `CREATE TEMP TABLE copied AS SELECT recorded.* FROM served_report_rows recorded
      JOIN served_report_current USING (revision) WHERE ordinal = 0;`,
    `UPDATE copied SET source_row_json = json_set(source_row_json${paths}), row_json = json_set(row_json${paths}), ${assigned(
      {
        active_date: endedAt,
        active_time: Date.parse(endedAt),
        campaign_key: `${MACHINE.id}:${harness}:${id}`,
        campaign_label: title,
        harness: LABELS[harness],
        ordinal: number,
        row_id: `session-row-v1:synthetic-${number}`,
        ...change,
      },
    )};`,
    'INSERT INTO served_report_rows SELECT * FROM copied;',
    'DROP TABLE copied;',
  ];
};

/** What Codex asked in a Session, and whether anybody answered. */
export interface CodexRequest {
  readonly answeredAt?: string;
  readonly askedAt: string;
  readonly rejectedAt?: string;
  readonly text: string;
}

export const codexWork = (number: number, lastEventAt: string, requests: readonly CodexRequest[]): string[] => [
  insert('codex_work_observations', {
    content_hash: 'c'.repeat(64),
    last_event_at: lastEventAt,
    machine_id: MACHINE.id,
    observation_json: JSON.stringify({
      forkedFromId: null,
      format: 'codex-work-v1',
      lastEventAt,
      latestUserMessageAt: null,
      omittedRequests: 0,
      originator: null,
      rejectedRecords: 0,
      requests: requests.map(({ answeredAt = null, askedAt, rejectedAt = null, text }, index) => ({
        acknowledgedAt: null,
        askedAt,
        callId: `call-${index + 1}`,
        questions: [{ answeredAt, id: `question-${index + 1}`, text, textTruncated: false }],
        rejectedAt,
        tool: 'request_user_input',
      })),
      source: 'cli',
      sourceSessionId: sessionId(number),
      threadSource: null,
    }),
    observed_at: july(15),
    source_session_id: sessionId(number),
  }),
  `INSERT INTO codex_work_collection_coverage SELECT machine_id, '${sessionId(number)}', collection_id, 1
    FROM codex_work_collection_coverage WHERE source_session_id = '';`,
];

/** A Session as Claude Desktop keeps it beside its transcript. */
export interface DesktopSession {
  readonly change?: Cells;
  readonly checkoutPath: string;
  readonly lastActivityAt: string;
  readonly number: number;
  readonly title: string;
}

const desktopId = (number: number): string => `local_${numbered(6, number)}`;

export const desktopSession = ({ change = {}, checkoutPath, lastActivityAt, number, title }: DesktopSession): string =>
  insert('claude_desktop_sessions', {
    account_directory: 'account',
    archived: 0,
    cli_session_id: sessionId(number),
    content_hash: 'd'.repeat(64),
    created_at: july(9),
    cwd: checkoutPath,
    declared_pull_requests_json: '[]',
    desktop_session_id: desktopId(number),
    file_modified_at: lastActivityAt,
    file_path: `/synthetic/${desktopId(number)}.json`,
    first_imported_at: july(15),
    format: 'claude-desktop-session-v1',
    last_activity_at: lastActivityAt,
    last_imported_at: july(15),
    machine_id: MACHINE.id,
    observed_at: july(15),
    open_suggestions_json: '[]',
    organization_directory: 'organization',
    prior_cli_session_ids_json: '[]',
    resolved_suggestions_json: '[]',
    side_session_notes_json: '[]',
    title,
    title_source: 'user',
    written_branches_json: '[]',
    ...change,
  });

export const declaration = (number: number, key: string, declaredAt: string, asks: string, change: Cells = {}) =>
  insert('claude_desktop_turn_declarations', {
    declaration_key: key,
    declared_at: declaredAt,
    desktop_session_id: desktopId(number),
    first_observed_at: july(15),
    machine_id: MACHINE.id,
    needs_action: asks,
    replied_at: null,
    status_category: 'blocked',
    status_detail: 'Synthetic state of a turn',
    superseded_at: null,
    superseded_by_key: null,
    ...change,
  });

/** One look of the source at the files of Claude Desktop, which read all of them. */
export const desktopCollected = (files: number): string =>
  insert('claude_desktop_collection_state', {
    collected_at: july(15),
    files_parsed: files,
    files_seen: files,
    machine_id: MACHINE.id,
    rejected: 0,
    truncated: 0,
    unsupported: 0,
  });

/** That a Session worked on a branch, as the report that is served has it. */
export const onBranch = (number: number, name: string, startedAt: string, role = 'interactive'): string =>
  `INSERT INTO work_session_branches (revision, link_key, machine_id, harness, session_id, role, repository_label, started_at)
    SELECT revision, '${branchKey(name)}', '${MACHINE.id}', 'codex', '${sessionId(number)}', '${role}', 'shop', '${startedAt}'
    FROM served_report_current;`;

export const combination = (member: number, kept: number, ticket: string, combinedAt: string): string =>
  insert('work_thread_combinations', {
    combine_command_id: numbered(4, member),
    combined_at: combinedAt,
    kept_thread_id: taskId(kept),
    member_thread_id: taskId(member),
    separate_command_id: null,
    separated_at: null,
    ticket_key: issueKey(ticket),
  });

export const intake = (key: string, change: Cells = {}): string =>
  insert('work_jira_intake', {
    assigned: 1,
    assigned_at: july(12),
    dismissed_at: null,
    first_seen_at: july(12),
    link_key: issueKey(key),
    machine_id: MACHINE.id,
    ...change,
  });

/** The recorded store with these rows in it as well. */
export const storeWith = (...rows: readonly (string | readonly string[])[]): string =>
  storeAfter(rows.flat().join('\n')).toString('base64');
