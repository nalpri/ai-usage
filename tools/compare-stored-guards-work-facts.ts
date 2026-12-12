import { Database } from 'bun:sqlite';
import { JIRA_ISSUE_KEY_PATTERN, WORK_ATTENTION_BOUNDS } from '@ai-usage/report-core/work-attention';
import {
  MAX_CLAUDE_DESKTOP_SESSION_ID_FILTER,
  MAX_CLAUDE_DESKTOP_SESSION_READ,
  MAX_WORK_FACT_QUERY_LIMIT,
  queryClaudeDesktopSessions,
  queryClaudeDesktopTurnDeclarations,
  queryLatestCheckoutStatusObservations,
  queryLatestJiraIssueObservations,
  queryLatestPullRequestObservations,
} from '@ai-usage/usage-store/reader';
import { queryJiraSyncState } from '@ai-usage/usage-store/writer';
import { Effect, Result } from 'effect';
import { describeFailure, sha256 } from './compare-stored-guards-shared';

// ---------------------------------------------------------------------------------------------------------------
// Work facts (plan 148 packet E2): pull requests, checkouts, Jira issues and checkpoints, Claude Desktop sessions
// and their turn declarations, each read through the store's own reader, partitioned so that no read is truncated.

/** Failed reads by `<tag>, <reason>`, sorted by reason. */
type ReadFailures = Readonly<Record<string, number>>;

/** What a run of reads returned, skipped and failed on; `truncatedReads` counts reads that were cut short anyway. */
class WorkFactReads {
  readonly failures: Record<string, number> = {};
  reads = 0;
  readonly returned: unknown[] = [];
  rowsInFailedReads = 0;
  skipped = 0;
  truncatedReads = 0;

  /** Runs one read over `rows` stored rows (or identities) and adds its outcome. */
  async run<A>(
    rows: number,
    read: Effect.Effect<A, unknown>,
    outcome: (success: A) => {
      readonly returned: readonly unknown[];
      readonly skipped: number;
      readonly truncated: boolean;
    },
  ): Promise<void> {
    this.reads += 1;
    const result = await Effect.runPromise(Effect.result(read));
    if (Result.isFailure(result)) {
      const reason = describeFailure(result.failure);
      this.failures[reason] = (this.failures[reason] ?? 0) + 1;
      this.rowsInFailedReads += rows;
      return;
    }
    const { returned, skipped, truncated } = outcome(result.success);
    this.returned.push(...returned);
    this.skipped += skipped;
    this.truncatedReads += truncated ? 1 : 0;
  }

  readFailures(): ReadFailures {
    return Object.fromEntries(Object.entries(this.failures).sort(([left], [right]) => left.localeCompare(right)));
  }
}

/**
 * Per identity, the latest observation and the latest successful one, as `queryLatestPullRequestObservations`,
 * `queryLatestCheckoutStatusObservations` or `queryLatestJiraIssueObservations` returns them (they re-validate those
 * two rows of each identity). One read per machine holding at most one read's worth of identities, otherwise one
 * read per batch of identities named by the reader's own filter.
 */
export interface LatestWorkFactsCount {
  readonly identities: number;
  readonly identitiesInFailedReads: number;
  /** Identities the reader's filters cannot name (a blank machine, or a key its batch filter refuses). */
  readonly identitiesNotQueryable: number;
  readonly items: number;
  /** sha256 of the returned items as JSON, read after read, in the order each read returns them. */
  readonly itemsSha256: string;
  readonly readFailures: ReadFailures;
  readonly reads: number;
  /** Stored rows the reads refused. */
  readonly skipped: number;
  readonly tablePresent: boolean;
  readonly truncatedReads: number;
}

/** Stored rows read once each, through `queryClaudeDesktopSessions` or `queryClaudeDesktopTurnDeclarations`. */
export interface WorkFactRowsCount {
  readonly readFailures: ReadFailures;
  readonly reads: number;
  readonly returned: number;
  /** sha256 of the returned values as JSON, read after read, in the order each read returns them. */
  readonly returnedSha256: string;
  readonly rows: number;
  readonly rowsInFailedReads: number;
  /** Rows the reader's filters cannot name (a blank machine or session id). */
  readonly rowsNotQueryable: number;
  /** Rows no read reached (`rows` less the returned, skipped, failed and unqueryable ones); 0 unless truncated. */
  readonly rowsNotReached: number;
  readonly skipped: number;
  readonly tablePresent: boolean;
  readonly truncatedReads: number;
}

/** The Jira synchronization checkpoints, one `queryJiraSyncState` read per stored machine. */
export interface JiraSyncStatesCount {
  readonly absent: number;
  readonly present: number;
  /** sha256 of the present states as JSON, in machine order. */
  readonly presentSha256: string;
  readonly readFailures: ReadFailures;
  readonly rows: number;
  readonly tablePresent: boolean;
  readonly unreadable: number;
}

export interface WorkFactsCount {
  readonly checkoutStatus: LatestWorkFactsCount;
  readonly claudeDesktopSessions: WorkFactRowsCount;
  readonly claudeDesktopTurnDeclarations: WorkFactRowsCount;
  readonly jiraIssues: LatestWorkFactsCount;
  readonly jiraSyncStates: JiraSyncStatesCount;
  readonly pullRequests: LatestWorkFactsCount;
}

/** Runs one partition query on the copy, opened read-only; `undefined` when the table is absent. */
const workFactCensus = <Row>(dbPath: string, table: string, sql: string): Row[] | undefined => {
  const db = new Database(dbPath, { readonly: true, strict: true });
  try {
    db.run('PRAGMA query_only = ON');
    const present = db
      .query<{ present: number }, [string]>(
        "SELECT COUNT(*) AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(table);
    return present?.present === 1 ? db.query<Row, []>(sql).all() : undefined;
  } finally {
    db.close();
  }
};

/** The readers' machine filter check: a non-blank id within the id bound. */
const isQueryableMachine = (machineId: unknown): machineId is string =>
  typeof machineId === 'string' && machineId.trim().length > 0 && machineId.length <= WORK_ATTENTION_BOUNDS.maxId;

const isNonBlankText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

const chunked = <T>(items: readonly T[], size: number): T[][] => {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
};

/** Groups partition rows by machine, in their query order. */
const byMachine = <Row extends { readonly machineId: unknown }>(rows: readonly Row[]): Map<unknown, Row[]> => {
  const groups = new Map<unknown, Row[]>();
  for (const row of rows) {
    const group = groups.get(row.machineId);
    if (group === undefined) {
      groups.set(row.machineId, [row]);
    } else {
      group.push(row);
    }
  }
  return groups;
};

interface LatestWorkFactSource<Identity extends { readonly machineId: unknown }> {
  /** Every stored identity as `machineId` plus the reader's identity columns, in a stable order. */
  readonly identitiesSql: string;
  /** Whether the reader's batch filter can name this identity. */
  readonly queryable: (identity: Identity) => boolean;
  readonly read: (
    dbPath: string,
    machineId: string,
    batch: readonly Identity[] | undefined,
  ) => Effect.Effect<
    { readonly items: readonly unknown[]; readonly skipped: number; readonly truncated: boolean },
    unknown
  >;
  readonly table: string;
}

const countLatestWorkFacts = async <Identity extends { readonly machineId: unknown }>(
  dbPath: string,
  source: LatestWorkFactSource<Identity>,
): Promise<LatestWorkFactsCount> => {
  const identities = workFactCensus<Identity>(dbPath, source.table, source.identitiesSql);
  const reads = new WorkFactReads();
  let notQueryable = 0;
  for (const [machineId, members] of byMachine(identities ?? [])) {
    if (!isQueryableMachine(machineId)) {
      notQueryable += members.length;
      continue;
    }
    if (members.length <= MAX_WORK_FACT_QUERY_LIMIT) {
      await reads.run(members.length, source.read(dbPath, machineId, undefined), (success) => ({
        ...success,
        returned: success.items,
      }));
      continue;
    }
    const named = members.filter(source.queryable);
    notQueryable += members.length - named.length;
    for (const batch of chunked(named, MAX_WORK_FACT_QUERY_LIMIT)) {
      await reads.run(batch.length, source.read(dbPath, machineId, batch), (success) => ({
        ...success,
        returned: success.items,
      }));
    }
  }
  return {
    identities: identities?.length ?? 0,
    identitiesInFailedReads: reads.rowsInFailedReads,
    identitiesNotQueryable: notQueryable,
    items: reads.returned.length,
    itemsSha256: sha256(JSON.stringify(reads.returned)),
    readFailures: reads.readFailures(),
    reads: reads.reads,
    skipped: reads.skipped,
    tablePresent: identities !== undefined,
    truncatedReads: reads.truncatedReads,
  };
};

interface PullRequestIdentity {
  readonly host: unknown;
  readonly machineId: unknown;
  readonly number: unknown;
  readonly repository: unknown;
}

const PULL_REQUEST_SOURCE: LatestWorkFactSource<PullRequestIdentity> = {
  identitiesSql: `SELECT machine_id AS machineId, host, repository, number FROM pull_request_observations
    GROUP BY machine_id, host, repository, number ORDER BY machine_id, host, repository, number`,
  queryable: (identity) =>
    typeof identity.host === 'string' &&
    typeof identity.repository === 'string' &&
    typeof identity.number === 'number' &&
    Number.isSafeInteger(identity.number) &&
    identity.number > 0,
  read: (dbPath, machineId, batch) =>
    queryLatestPullRequestObservations({
      dbPath,
      limit: MAX_WORK_FACT_QUERY_LIMIT,
      machineId,
      ...(batch === undefined
        ? {}
        : {
            links: batch.map((identity) => ({
              host: String(identity.host),
              number: Number(identity.number),
              repository: String(identity.repository),
            })),
          }),
    }),
  table: 'pull_request_observations',
};

interface CheckoutIdentity {
  readonly checkoutPath: unknown;
  readonly machineId: unknown;
}

const CHECKOUT_SOURCE: LatestWorkFactSource<CheckoutIdentity> = {
  identitiesSql: `SELECT machine_id AS machineId, checkout_path AS checkoutPath FROM checkout_status_observations
    GROUP BY machine_id, checkout_path ORDER BY machine_id, checkout_path`,
  queryable: (identity) => typeof identity.checkoutPath === 'string' && identity.checkoutPath.length > 0,
  read: (dbPath, machineId, batch) =>
    queryLatestCheckoutStatusObservations({
      dbPath,
      limit: MAX_WORK_FACT_QUERY_LIMIT,
      machineId,
      ...(batch === undefined ? {} : { paths: batch.map((identity) => String(identity.checkoutPath)) }),
    }),
  table: 'checkout_status_observations',
};

interface JiraIssueIdentity {
  readonly issueKey: unknown;
  readonly machineId: unknown;
}

const JIRA_ISSUE_SOURCE: LatestWorkFactSource<JiraIssueIdentity> = {
  identitiesSql: `SELECT machine_id AS machineId, issue_key AS issueKey FROM jira_issue_observations
    GROUP BY machine_id, issue_key ORDER BY machine_id, issue_key`,
  queryable: (identity) => typeof identity.issueKey === 'string' && JIRA_ISSUE_KEY_PATTERN.test(identity.issueKey),
  read: (dbPath, machineId, batch) =>
    queryLatestJiraIssueObservations({
      dbPath,
      limit: MAX_WORK_FACT_QUERY_LIMIT,
      machineId,
      ...(batch === undefined ? {} : { keys: batch.map((identity) => String(identity.issueKey)) }),
    }),
  table: 'jira_issue_observations',
};

interface SessionPartition {
  readonly desktopSessionId: unknown;
  readonly machineId: unknown;
  readonly rows: number;
}

const rowsCount = (
  reads: WorkFactReads,
  rows: number,
  notQueryable: number,
  tablePresent: boolean,
): WorkFactRowsCount => ({
  readFailures: reads.readFailures(),
  reads: reads.reads,
  returned: reads.returned.length,
  returnedSha256: sha256(JSON.stringify(reads.returned)),
  rows,
  rowsInFailedReads: reads.rowsInFailedReads,
  rowsNotQueryable: notQueryable,
  rowsNotReached: rows - reads.returned.length - reads.skipped - reads.rowsInFailedReads - notQueryable,
  skipped: reads.skipped,
  tablePresent,
  truncatedReads: reads.truncatedReads,
});

const sessionPartitions = (dbPath: string, table: string): SessionPartition[] | undefined =>
  workFactCensus<SessionPartition>(
    dbPath,
    table,
    `SELECT machine_id AS machineId, desktop_session_id AS desktopSessionId, COUNT(*) AS rows FROM ${table}
      GROUP BY machine_id, desktop_session_id ORDER BY machine_id, desktop_session_id`,
  );

/**
 * One read per machine holding at most one read's worth of sessions (most recently active first), otherwise one
 * read per batch of session ids. A machine holds each session once (`idx_claude_desktop_sessions_identity`).
 */
const countClaudeDesktopSessions = async (dbPath: string): Promise<WorkFactRowsCount> => {
  const partitions = sessionPartitions(dbPath, 'claude_desktop_sessions');
  const reads = new WorkFactReads();
  let notQueryable = 0;
  for (const [machineId, sessions] of byMachine(partitions ?? [])) {
    const rows = sessions.reduce((total, session) => total + session.rows, 0);
    if (!isQueryableMachine(machineId)) {
      notQueryable += rows;
      continue;
    }
    const named = sessions.filter((session) => isNonBlankText(session.desktopSessionId));
    const batches: (readonly SessionPartition[] | undefined)[] =
      rows <= MAX_CLAUDE_DESKTOP_SESSION_READ ? [undefined] : chunked(named, MAX_CLAUDE_DESKTOP_SESSION_ID_FILTER);
    if (batches[0] !== undefined) {
      notQueryable += sessions
        .filter((session) => !isNonBlankText(session.desktopSessionId))
        .reduce((total, session) => total + session.rows, 0);
    }
    for (const batch of batches) {
      await reads.run(
        batch === undefined ? rows : batch.reduce((total, session) => total + session.rows, 0),
        queryClaudeDesktopSessions({
          dbPath,
          limit: MAX_CLAUDE_DESKTOP_SESSION_READ,
          machineId,
          ...(batch === undefined
            ? {}
            : { desktopSessionIds: batch.map((session) => String(session.desktopSessionId)) }),
        }),
        (success) => ({ returned: success.observations, skipped: success.skipped, truncated: success.truncated }),
      );
    }
  }
  const rows = (partitions ?? []).reduce((total, session) => total + session.rows, 0);
  return rowsCount(reads, rows, notQueryable, partitions !== undefined);
};

/**
 * One read per batch of a machine's session ids. The reader returns at most `maxDeclarationsPerSession` rows per
 * session it names (the bound the import keeps), so a batch whose sessions hold more counts as truncated.
 */
const countClaudeDesktopTurnDeclarations = async (dbPath: string): Promise<WorkFactRowsCount> => {
  const partitions = sessionPartitions(dbPath, 'claude_desktop_turn_declarations');
  const reads = new WorkFactReads();
  let notQueryable = 0;
  for (const [machineId, sessions] of byMachine(partitions ?? [])) {
    const named = sessions.filter((session) => isNonBlankText(session.desktopSessionId));
    if (!isQueryableMachine(machineId)) {
      notQueryable += sessions.reduce((total, session) => total + session.rows, 0);
      continue;
    }
    notQueryable += sessions
      .filter((session) => !isNonBlankText(session.desktopSessionId))
      .reduce((total, session) => total + session.rows, 0);
    for (const batch of chunked(named, MAX_CLAUDE_DESKTOP_SESSION_ID_FILTER)) {
      const rows = batch.reduce((total, session) => total + session.rows, 0);
      await reads.run(
        rows,
        queryClaudeDesktopTurnDeclarations({
          dbPath,
          desktopSessionIds: batch.map((session) => String(session.desktopSessionId)),
          machineId,
        }),
        (success) => ({
          returned: success.declarations,
          skipped: success.skipped,
          truncated: rows > batch.length * WORK_ATTENTION_BOUNDS.maxDeclarationsPerSession,
        }),
      );
    }
  }
  const rows = (partitions ?? []).reduce((total, session) => total + session.rows, 0);
  return rowsCount(reads, rows, notQueryable, partitions !== undefined);
};

const countJiraSyncStates = async (dbPath: string): Promise<JiraSyncStatesCount> => {
  const machines = workFactCensus<{ readonly machineId: string }>(
    dbPath,
    'jira_sync_state',
    'SELECT machine_id AS machineId FROM jira_sync_state ORDER BY machine_id',
  );
  const counts = { absent: 0, present: 0, unreadable: 0 };
  const states: unknown[] = [];
  const failures: Record<string, number> = {};
  for (const { machineId } of machines ?? []) {
    const result = await Effect.runPromise(Effect.result(queryJiraSyncState({ dbPath, machineId })));
    if (Result.isFailure(result)) {
      const reason = describeFailure(result.failure);
      failures[reason] = (failures[reason] ?? 0) + 1;
      continue;
    }
    counts[result.success.kind] += 1;
    if (result.success.kind === 'present') {
      states.push(result.success.state);
    }
  }
  return {
    ...counts,
    presentSha256: sha256(JSON.stringify(states)),
    readFailures: Object.fromEntries(Object.entries(failures).sort(([left], [right]) => left.localeCompare(right))),
    rows: machines?.length ?? 0,
    tablePresent: machines !== undefined,
  };
};

export const countWorkFacts = async (dbPath: string): Promise<WorkFactsCount> => ({
  checkoutStatus: await countLatestWorkFacts(dbPath, CHECKOUT_SOURCE),
  claudeDesktopSessions: await countClaudeDesktopSessions(dbPath),
  claudeDesktopTurnDeclarations: await countClaudeDesktopTurnDeclarations(dbPath),
  jiraIssues: await countLatestWorkFacts(dbPath, JIRA_ISSUE_SOURCE),
  jiraSyncStates: await countJiraSyncStates(dbPath),
  pullRequests: await countLatestWorkFacts(dbPath, PULL_REQUEST_SOURCE),
});
