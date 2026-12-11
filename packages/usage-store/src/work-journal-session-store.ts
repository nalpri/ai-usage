import { isSerializedUsageRow, type SerializedUsageRow } from '@ai-usage/report-core/report-data';
import type { ClaudeDesktopSessionObservation } from '@ai-usage/report-core/work-attention';
import { branchLinkKey } from '@ai-usage/report-core/work-thread';
import { Effect } from 'effect';
import { queryClaudeDesktopSessions } from './claude-desktop-session-store';
import { withinReadTransaction, withUsageStoreReader } from './connections';
import { type UsageStoreError, usageStoreError, usageStoreReadError } from './errors';
import type { SqliteDatabase } from './sqlite-database';
import { tableExists } from './sqlite-database';
import { decodeStoredJson } from './stored-json';
import { BRANCH_ROOT_ROLES } from './work-thread-reads';

/**
 * The store reads behind the Work Journal session card (ADR 0120): what the usage store holds about one Claude
 * CLI session, found by its transcript id. Every read here is bounded and read-only; the caller runs them on one
 * snapshot (`withUsageStoreReadSnapshot`) so they agree with each other.
 *
 * Index use, stated once:
 * - the session's own served row is found by its identity inside `source_row_json`, which no index covers: the
 *   read scans the current revision's rows (as `querySessionRowsBySourceSessionIds` does) and stops at the first;
 * - its sub-agent rows share its served campaign (the campaign key folds declared parents), so they are read
 *   through `idx_served_report_rows_campaign`, at most `MAX_WORK_JOURNAL_SUB_AGENT_ROWS`;
 * - branch peers are read through `idx_work_session_branches_key`;
 * - pull requests by head branch use the identity index's `machine_id` prefix only;
 * - Desktop sessions are found by `idx_claude_desktop_sessions_cli`; a prior CLI id and the sessions launched from
 *   one Desktop session have no index and scan the machine's Desktop rows.
 */

const WORK_JOURNAL_CLAUDE_HARNESS_KEY = 'claude';
/** Sub-agent rows one card reads; a session with more fails visibly rather than summing a part. */
const MAX_WORK_JOURNAL_SUB_AGENT_ROWS = 5000;
/** Branch names one peer or head-branch read accepts. */
const MAX_WORK_JOURNAL_BRANCH_NAMES = 64;
/** Peers listed per branch at most. */
const MAX_WORK_JOURNAL_PEERS_PER_BRANCH = 32;
/** Distinct pull requests one head-branch read returns at most. */
const MAX_WORK_JOURNAL_BRANCH_PULL_REQUESTS = 200;
/** Desktop sessions launched from one that are read at most. */
const MAX_WORK_JOURNAL_LAUNCHED = 200;
const MAX_IDENTIFIER = 512;
const MAX_ALIASES_JSON = 64 * 1024;

const validIdentifier = (value: string): boolean => value.trim().length > 0 && value.length <= MAX_IDENTIFIER;
const validLimit = (value: number, maximum: number): boolean =>
  Number.isSafeInteger(value) && value > 0 && value <= maximum;

const invalidInput = (operation: string, dbPath: string, message: string): Effect.Effect<never, UsageStoreError> =>
  Effect.fail(usageStoreError(operation, dbPath, message, 'invalid-input'));

const currentServedRevision = (db: SqliteDatabase): { generated_at: string; revision: string } | null =>
  db
    .query(`
      SELECT revisions.revision AS revision, revisions.generated_at AS generated_at
      FROM served_report_current AS current
      INNER JOIN served_report_revisions AS revisions USING (revision)
      WHERE current.singleton = 1 AND revisions.complete = 1
    `)
    .get() as { generated_at: string; revision: string } | null;

// ---------------------------------------------------------------------------------------------------------------
// Served rows
// ---------------------------------------------------------------------------------------------------------------

export interface QueryWorkJournalServedSessionInput {
  readonly cliSessionId: string;
  readonly dbPath: string;
  readonly machineId: string;
  /** The most sub-agent rows returned; the count stays whole. 1 to `MAX_WORK_JOURNAL_SUB_AGENT_ROWS`. */
  readonly subAgentLimit: number;
}

export interface WorkJournalServedSession {
  /** The consulted revision's `generated_at`; `null` with `revision`. */
  readonly generatedAt: string | null;
  /** The session's own row of that revision, or `null` when the revision has none. */
  readonly own: { readonly row: SerializedUsageRow; readonly rowId: string } | null;
  /** The served revision consulted, or `null` when none is published (then nothing else is read). */
  readonly revision: string | null;
  /** How many rows of the same revision declare the session as their parent. */
  readonly subAgentCount: number;
  /** Those rows in served order, the first `subAgentLimit` of them. */
  readonly subAgentRows: readonly SerializedUsageRow[];
}

interface ServedRowRecord {
  campaign_key: unknown;
  row_id: unknown;
  source_row_json: unknown;
}

const parsedServedRow = (dbPath: string, record: ServedRowRecord): SerializedUsageRow => {
  const decoded =
    typeof record.source_row_json === 'string'
      ? decodeStoredJson('served_report_rows.source_row_json', record.source_row_json, (value) =>
          isSerializedUsageRow(value) ? value : null,
        )
      : null;
  // A row the served-row parser refuses is a projection this code cannot read: visible, never skipped.
  if (!decoded?.ok) {
    throw usageStoreError(
      'queryWorkJournalServedSession',
      dbPath,
      `Served row ${String(record.row_id)} is not a usage row this version reads`,
      'corrupt',
    );
  }
  return decoded.value;
};

const OWN_ROW_SQL = `
  SELECT row_id, campaign_key, source_row_json
  FROM served_report_rows
  WHERE revision = ?
    AND machine_id = ?
    AND json_extract(source_row_json, '$.source.harnessKey') = ?
    AND json_extract(source_row_json, '$.source.sourceSessionId') = ?
  ORDER BY ordinal
  LIMIT 1
`;

const SUB_AGENT_ROWS_SQL = `
  SELECT row_id, campaign_key, source_row_json
  FROM served_report_rows
  WHERE revision = ?
    AND campaign_key = ?
    AND campaign_root = 0
    AND machine_id = ?
    AND json_extract(source_row_json, '$.source.parentSourceSessionId') = ?
  ORDER BY ordinal
  LIMIT ?
`;

const SUB_AGENT_COUNT_SQL = `
  SELECT COUNT(*) AS total
  FROM served_report_rows
  WHERE revision = ?
    AND campaign_key = ?
    AND campaign_root = 0
    AND machine_id = ?
    AND json_extract(source_row_json, '$.source.parentSourceSessionId') = ?
`;

/**
 * The session's own served row and its sub-agent rows, in the current served revision. Sub-agents are read within
 * the session's campaign (every row of a declared lineage shares it), so the read stays on the campaign index.
 */
export const queryWorkJournalServedSession = (
  input: QueryWorkJournalServedSessionInput,
): Effect.Effect<WorkJournalServedSession, UsageStoreError> => {
  if (!(validIdentifier(input.cliSessionId) && validIdentifier(input.machineId))) {
    return invalidInput('queryWorkJournalServedSession', input.dbPath, 'Session identity is invalid');
  }
  if (
    !Number.isSafeInteger(input.subAgentLimit) ||
    input.subAgentLimit < 1 ||
    input.subAgentLimit > MAX_WORK_JOURNAL_SUB_AGENT_ROWS
  ) {
    return invalidInput('queryWorkJournalServedSession', input.dbPath, 'Sub-agent limit is invalid');
  }
  return withUsageStoreReader(input.dbPath, (db) =>
    Effect.try({
      try: (): WorkJournalServedSession =>
        withinReadTransaction(db, () => {
          const current = currentServedRevision(db);
          if (current === null) {
            return { generatedAt: null, own: null, revision: null, subAgentCount: 0, subAgentRows: [] };
          }
          const record = db
            .query(OWN_ROW_SQL)
            .get(
              current.revision,
              input.machineId,
              WORK_JOURNAL_CLAUDE_HARNESS_KEY,
              input.cliSessionId,
            ) as ServedRowRecord | null;
          if (record === null) {
            return {
              generatedAt: current.generated_at,
              own: null,
              revision: current.revision,
              subAgentCount: 0,
              subAgentRows: [],
            };
          }
          if (typeof record.row_id !== 'string' || typeof record.campaign_key !== 'string') {
            throw usageStoreError(
              'queryWorkJournalServedSession',
              input.dbPath,
              'A served row has no row id or campaign',
              'corrupt',
            );
          }
          const row = parsedServedRow(input.dbPath, record);
          const lineage = [current.revision, record.campaign_key, input.machineId, input.cliSessionId] as const;
          const counted = db.query(SUB_AGENT_COUNT_SQL).get(...lineage) as { total: unknown } | null;
          if (typeof counted?.total !== 'number') {
            throw usageStoreError(
              'queryWorkJournalServedSession',
              input.dbPath,
              'The sub-agent count is not a number',
              'corrupt',
            );
          }
          const children = db.query(SUB_AGENT_ROWS_SQL).all(...lineage, input.subAgentLimit) as ServedRowRecord[];
          return {
            generatedAt: current.generated_at,
            own: { row, rowId: record.row_id },
            revision: current.revision,
            subAgentCount: counted.total,
            subAgentRows: children.map((child) => parsedServedRow(input.dbPath, child)),
          };
        }),
      catch: (cause) => usageStoreReadError('queryWorkJournalServedSession', input.dbPath, cause),
    }),
  );
};

// ---------------------------------------------------------------------------------------------------------------
// Branch peers
// ---------------------------------------------------------------------------------------------------------------

export interface QueryWorkJournalBranchPeersInput {
  readonly branchNames: readonly string[];
  readonly cliSessionId: string;
  readonly dbPath: string;
  readonly machineId: string;
  /** Peers returned per branch, the most recently started first. */
  readonly perBranch: number;
  /** The repository the session's harness recorded; the branch keys are computed from it. */
  readonly repository: { readonly host: string; readonly ownerPath: string };
}

export interface WorkJournalBranchPeer {
  readonly harnessKey: string;
  readonly sessionId: string;
  readonly startedAt: string | null;
  readonly title: string | null;
}

export interface WorkJournalBranchPeers {
  readonly name: string;
  /** Every other root session the branch index holds for the branch. */
  readonly peerCount: number;
  readonly peers: readonly WorkJournalBranchPeer[];
}

interface PeerRecord {
  harness: unknown;
  name: unknown;
  peer_count: unknown;
  session_id: unknown;
  started_at: unknown;
  title: unknown;
}

/**
 * The SSH host aliases the branch index was built with, as `reconcileWorkBranches` stored them beside it: the
 * index keys a remote by its aliased host, so the card computes the same key.
 */
const branchIndexAliases = (db: SqliteDatabase, dbPath: string): ReadonlyMap<string, string> => {
  const build = db
    .query('SELECT aliases_json FROM work_session_branch_builds ORDER BY built_at DESC LIMIT 1')
    .get() as {
    aliases_json: unknown;
  } | null;
  const aliases = new Map<string, string>();
  if (build === null) {
    return aliases;
  }
  const decoded =
    typeof build.aliases_json === 'string' && build.aliases_json.length <= MAX_ALIASES_JSON
      ? decodeStoredJson('work_session_branch_builds.aliases_json', build.aliases_json, (value) =>
          Array.isArray(value) ? value : null,
        )
      : null;
  if (!decoded?.ok) {
    throw usageStoreError('queryWorkJournalBranchPeers', dbPath, 'The branch index aliases do not decode', 'corrupt');
  }
  for (const entry of decoded.value) {
    if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') {
      aliases.set(entry[0], entry[1]);
    }
  }
  return aliases;
};

const PEERS_SQL = `
  WITH keys(link_key, name) AS (
    SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)
  ),
  peers AS (
    SELECT keys.name AS name, sb.harness AS harness, sb.session_id AS session_id,
      MIN(sb.started_at) AS started_at, MAX(sb.title) AS title
    FROM keys
    INNER JOIN work_session_branches sb ON sb.link_key = keys.link_key AND sb.machine_id = ?
    WHERE sb.role IN ${BRANCH_ROOT_ROLES}
      AND NOT (sb.harness = ? AND sb.session_id = ?)
    GROUP BY keys.name, sb.harness, sb.session_id
  ),
  ranked AS (
    SELECT *,
      ROW_NUMBER() OVER (
        PARTITION BY name ORDER BY started_at IS NULL, started_at DESC, harness, session_id
      ) AS peer_rank,
      COUNT(*) OVER (PARTITION BY name) AS peer_count
    FROM peers
  )
  SELECT name, harness, session_id, started_at, title, peer_count FROM ranked
  WHERE peer_rank <= ?
  ORDER BY name, peer_rank
`;

const peerOf = (record: PeerRecord): WorkJournalBranchPeer | null => {
  if (typeof record.harness !== 'string' || typeof record.session_id !== 'string') {
    return null;
  }
  return {
    harnessKey: record.harness,
    sessionId: record.session_id,
    startedAt: typeof record.started_at === 'string' ? record.started_at : null,
    title: typeof record.title === 'string' ? record.title : null,
  };
};

/**
 * The other root sessions the branch index (ADR 0081) holds for each named branch of one repository: how many,
 * and the most recently started few. One statement over every branch. The keys are computed from the session's
 * repository, never from the session's own index rows, which it may not have. Sub-agent, delegated and review
 * rows are not peers, as for a task's branch evidence.
 */
export const queryWorkJournalBranchPeers = (
  input: QueryWorkJournalBranchPeersInput,
): Effect.Effect<readonly WorkJournalBranchPeers[], UsageStoreError> => {
  const names = [...new Set(input.branchNames)];
  if (
    !(
      validIdentifier(input.cliSessionId) &&
      validIdentifier(input.machineId) &&
      validIdentifier(input.repository.host) &&
      validIdentifier(input.repository.ownerPath) &&
      names.length <= MAX_WORK_JOURNAL_BRANCH_NAMES &&
      names.every(validIdentifier) &&
      validLimit(input.perBranch, MAX_WORK_JOURNAL_PEERS_PER_BRANCH)
    )
  ) {
    return invalidInput('queryWorkJournalBranchPeers', input.dbPath, 'Branch peer query is invalid or out of bounds');
  }
  if (names.length === 0) {
    return Effect.succeed([]);
  }
  return withUsageStoreReader(input.dbPath, (db) =>
    Effect.try({
      try: (): readonly WorkJournalBranchPeers[] =>
        withinReadTransaction(db, () => {
          // The query-only reader cannot create the table: its absence is a typed `schema-too-old`, never "no peers".
          if (!(tableExists(db, 'work_session_branches') && tableExists(db, 'work_session_branch_builds'))) {
            throw usageStoreError(
              'queryWorkJournalBranchPeers',
              input.dbPath,
              'The engine must migrate the work thread tables before they can be read',
              'schema-too-old',
            );
          }
          const aliases = branchIndexAliases(db, input.dbPath);
          const host = input.repository.host.toLowerCase();
          const keyed = names.map((name) => [
            branchLinkKey({
              host: aliases.get(host) ?? host,
              ref: name,
              repository: input.repository.ownerPath.toLowerCase(),
            }),
            name,
          ]);
          const records = db
            .query(PEERS_SQL)
            .all(
              JSON.stringify(keyed),
              input.machineId,
              WORK_JOURNAL_CLAUDE_HARNESS_KEY,
              input.cliSessionId,
              input.perBranch,
            ) as PeerRecord[];
          const byName = new Map<string, { peerCount: number; peers: WorkJournalBranchPeer[] }>();
          for (const record of records) {
            const peer = peerOf(record);
            if (typeof record.name !== 'string' || typeof record.peer_count !== 'number' || peer === null) {
              throw usageStoreError(
                'queryWorkJournalBranchPeers',
                input.dbPath,
                'A branch index row is out of shape',
                'corrupt',
              );
            }
            const entry = byName.get(record.name) ?? { peerCount: record.peer_count, peers: [] };
            entry.peers.push(peer);
            byName.set(record.name, entry);
          }
          return names.map((name) => ({ name, ...(byName.get(name) ?? { peerCount: 0, peers: [] }) }));
        }),
      catch: (cause) => usageStoreReadError('queryWorkJournalBranchPeers', input.dbPath, cause),
    }),
  );
};

// ---------------------------------------------------------------------------------------------------------------
// Pull requests by head branch
// ---------------------------------------------------------------------------------------------------------------

export interface QueryWorkJournalBranchPullRequestsInput {
  readonly dbPath: string;
  readonly headRefs: readonly string[];
  readonly limit: number;
  readonly machineId: string;
  /** `owner/name`, compared without case: a remote and GitHub may spell it differently. */
  readonly repository: string;
}

export interface WorkJournalPullRequestIdentity {
  readonly host: string;
  readonly number: number;
  readonly repository: string;
}

const BRANCH_PULL_REQUESTS_SQL = `
  SELECT MIN(host) AS host, MIN(repository) AS repository, number
  FROM pull_request_observations
  WHERE machine_id = ?
    AND repository = ? COLLATE NOCASE
    AND head_ref IN (SELECT value FROM json_each(?))
    AND (cross_repository IS NULL OR cross_repository = 0)
  GROUP BY LOWER(host), LOWER(repository), number
  ORDER BY MAX(observed_at) DESC, number DESC
  LIMIT ?
`;

/**
 * The pull requests ever observed in `repository` whose head is one of `headRefs`, the most recently observed
 * first. A fork's head names a branch of another repository, so a cross-repository pull request is left out.
 */
export const queryWorkJournalBranchPullRequests = (
  input: QueryWorkJournalBranchPullRequestsInput,
): Effect.Effect<readonly WorkJournalPullRequestIdentity[], UsageStoreError> => {
  const headRefs = [...new Set(input.headRefs)];
  if (
    !(
      validIdentifier(input.machineId) &&
      validIdentifier(input.repository) &&
      headRefs.length <= MAX_WORK_JOURNAL_BRANCH_NAMES &&
      headRefs.every(validIdentifier) &&
      validLimit(input.limit, MAX_WORK_JOURNAL_BRANCH_PULL_REQUESTS)
    )
  ) {
    return invalidInput(
      'queryWorkJournalBranchPullRequests',
      input.dbPath,
      'Head branch pull request query is invalid or out of bounds',
    );
  }
  if (headRefs.length === 0) {
    return Effect.succeed([]);
  }
  return withUsageStoreReader(input.dbPath, (db) =>
    Effect.try({
      try: (): readonly WorkJournalPullRequestIdentity[] =>
        (
          db
            .query(BRANCH_PULL_REQUESTS_SQL)
            .all(input.machineId, input.repository, JSON.stringify(headRefs), input.limit) as {
            host: unknown;
            number: unknown;
            repository: unknown;
          }[]
        ).map((record) => {
          if (
            typeof record.host !== 'string' ||
            typeof record.repository !== 'string' ||
            typeof record.number !== 'number'
          ) {
            throw usageStoreError(
              'queryWorkJournalBranchPullRequests',
              input.dbPath,
              'A pull request observation is out of shape',
              'corrupt',
            );
          }
          return { host: record.host, number: record.number, repository: record.repository };
        }),
      catch: (cause) => usageStoreReadError('queryWorkJournalBranchPullRequests', input.dbPath, cause),
    }),
  );
};

// ---------------------------------------------------------------------------------------------------------------
// Desktop registry
// ---------------------------------------------------------------------------------------------------------------

export interface QueryWorkJournalDesktopSessionsInput {
  readonly cliSessionId: string;
  readonly dbPath: string;
  /** Launched sessions returned at most, the newest first. */
  readonly launchedLimit: number;
  readonly machineId: string;
}

export interface WorkJournalDesktopSessions {
  /** The newest of them first, at most `launchedLimit`, as the contract parser accepts them. */
  readonly launched: readonly ClaudeDesktopSessionObservation[];
  /** Desktop sessions whose registry entry names this one as their origin, every one counted. */
  readonly launchedCount: number;
  /** The Desktop session this one was launched from, when its registry entry names one that is stored. */
  readonly launchedFrom: ClaudeDesktopSessionObservation | null;
  /** The Desktop session whose CLI id (current, else prior) is the session's, the most recently active. */
  readonly session: ClaudeDesktopSessionObservation | null;
  /** True when the session's own Desktop row exists but the contract parser refused it. */
  readonly sessionRefused: boolean;
  /** Stored rows found here that the contract parser refused, the session's own included. */
  readonly skipped: number;
}

const SESSION_BY_CLI_SQL = `
  SELECT desktop_session_id, spawned_from_session_id FROM claude_desktop_sessions
  WHERE machine_id = ? AND cli_session_id = ?
  ORDER BY last_activity_at DESC, id DESC
  LIMIT 1
`;

const SESSION_BY_PRIOR_CLI_SQL = `
  SELECT desktop_session_id, spawned_from_session_id FROM claude_desktop_sessions
  WHERE machine_id = ?
    AND json_valid(prior_cli_session_ids_json)
    AND EXISTS (SELECT 1 FROM json_each(prior_cli_session_ids_json) WHERE value = ?)
  ORDER BY last_activity_at DESC, id DESC
  LIMIT 1
`;

const LAUNCHED_SQL = `
  SELECT desktop_session_id, COUNT(*) OVER () AS launched_count FROM claude_desktop_sessions
  WHERE machine_id = ? AND spawned_from_session_id = ?
  ORDER BY created_at DESC, id DESC
  LIMIT ?
`;

interface DesktopIdentityRecord {
  desktop_session_id: string;
  spawned_from_session_id: string | null;
}

interface DesktopIds {
  readonly launchedCount: number;
  readonly launchedFromId: string | null;
  readonly launchedIds: readonly string[];
  readonly sessionId: string | null;
}

const desktopIds = (db: SqliteDatabase, input: QueryWorkJournalDesktopSessionsInput): DesktopIds =>
  withinReadTransaction(db, () => {
    const found =
      (db.query(SESSION_BY_CLI_SQL).get(input.machineId, input.cliSessionId) as DesktopIdentityRecord | null) ??
      (db.query(SESSION_BY_PRIOR_CLI_SQL).get(input.machineId, input.cliSessionId) as DesktopIdentityRecord | null);
    if (found === null) {
      return { launchedCount: 0, launchedIds: [], launchedFromId: null, sessionId: null };
    }
    const launched = db.query(LAUNCHED_SQL).all(input.machineId, found.desktop_session_id, input.launchedLimit) as {
      desktop_session_id: string;
      launched_count: number;
    }[];
    return {
      launchedCount: launched[0]?.launched_count ?? 0,
      launchedIds: launched.map((record) => record.desktop_session_id),
      launchedFromId: found.spawned_from_session_id,
      sessionId: found.desktop_session_id,
    };
  });

/**
 * The session's Claude Desktop registry entry, the entry it was launched from and the entries launched from it.
 * Rows are re-validated by the same decode every Desktop read uses (`queryClaudeDesktopSessions`); a refused row
 * is counted in `skipped`, never partially trusted.
 */
export const queryWorkJournalDesktopSessions = (
  input: QueryWorkJournalDesktopSessionsInput,
): Effect.Effect<WorkJournalDesktopSessions, UsageStoreError> => {
  if (
    !(
      validIdentifier(input.cliSessionId) &&
      validIdentifier(input.machineId) &&
      validLimit(input.launchedLimit, MAX_WORK_JOURNAL_LAUNCHED)
    )
  ) {
    return invalidInput('queryWorkJournalDesktopSessions', input.dbPath, 'Desktop session query is invalid');
  }
  return Effect.gen(function* () {
    const ids = yield* withUsageStoreReader(input.dbPath, (db) =>
      Effect.try({
        try: () => desktopIds(db, input),
        catch: (cause) => usageStoreReadError('queryWorkJournalDesktopSessions', input.dbPath, cause),
      }),
    );
    if (ids.sessionId === null) {
      return { launched: [], launchedCount: 0, launchedFrom: null, session: null, sessionRefused: false, skipped: 0 };
    }
    const wanted = [ids.sessionId, ...(ids.launchedFromId === null ? [] : [ids.launchedFromId]), ...ids.launchedIds];
    const read = yield* queryClaudeDesktopSessions({
      dbPath: input.dbPath,
      desktopSessionIds: [...new Set(wanted)],
      limit: wanted.length,
      machineId: input.machineId,
    });
    const byId = new Map(read.observations.map((observation) => [observation.desktopSessionId, observation]));
    const session = byId.get(ids.sessionId) ?? null;
    return {
      launched: ids.launchedIds.flatMap((id) => byId.get(id) ?? []),
      launchedCount: ids.launchedCount,
      launchedFrom: ids.launchedFromId === null ? null : (byId.get(ids.launchedFromId) ?? null),
      session,
      sessionRefused: session === null,
      skipped: read.skipped,
    };
  });
};
