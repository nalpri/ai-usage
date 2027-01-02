import {
  type LocalHistoryError,
  type LocalHistoryWarning,
  localHistoryWarningFromError,
} from '@ai-usage/local-machine/errors';
import { readLocalGitRepository } from '@ai-usage/local-machine/local-git';
import { type LocalHistoryDatabase, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import {
  createOpenCodeMessageClaims,
  OPENCODE_DIRECT_USER_PART_PREDICATE,
  OPENCODE_MESSAGE_METRIC_COLUMNS,
  OPENCODE_SCHEMA_SQL,
  OPENCODE_SKILL_PART_PREDICATE,
  OPENCODE_TOOL_PART_PREDICATE,
  OPENCODE_V2_COMPACTION_METRICS,
  OPENCODE_V2_SKILL_CONTENT_PREDICATE,
  OPENCODE_V2_TOOL_CONTENT_PREDICATE,
  type OpenCodeSchemaKind,
  openCodeSchemaError,
  openCodeSchemaKinds,
} from '@ai-usage/local-machine/opencode-schema';
import {
  buildOpenCodeProjectionSummary,
  decodeOpenCodeMessageColumns,
  decodeOpenCodeSkillPart,
  isOpenCodeForeignUsageProvider,
  type OpenCodeMessageColumnRow,
  type OpenCodeMessageFact,
  partitionOpenCodeUsageFacts,
} from '@ai-usage/local-machine/opencode-session-facts';
import { resolvePathCandidates } from '@ai-usage/local-machine/platform-paths';
import { base } from '@ai-usage/local-machine/text';
import { mergeSessionLaunchEvidence, type SessionLaunchEvidence } from '@ai-usage/report-core/session-lineage';
import { parseSessionVcsContext, type SessionVcsContext } from '@ai-usage/report-core/session-vcs';
import {
  type SkillObservation,
  type SkillObservationCollectionCompleteness,
  skillObservationIdentity,
} from '@ai-usage/report-core/skill-observation';
import type { TitleSource } from '@ai-usage/report-core/types';
import { actualCost } from '@ai-usage/report-core/usage-row';
import { Effect } from 'effect';
import { type CollectedSession, sessionToUsageRow } from '../collected-session';
import {
  type CollectionCache,
  type CountedDatabaseReading,
  collectionCacheWarning,
  databaseFingerprint,
  keepUnrecognizedTypeNames,
  MAX_UNRECOGNIZED_DATABASE_TYPES,
  openCollectionCache,
  reviveCountedDatabaseReading,
} from '../collector-cache';
import {
  metricValidationWarning,
  parseNonNegativeSafeInteger,
  parseOptionalNonNegativeSafeInteger,
  skillObservationTruncationWarning,
  skillObservationValidationWarning,
  unrecognizedHistoryRecordWarning,
} from '../metric-validation';
import { withPerfSpan } from '../perf';
import type { CollectorRow } from '../rtk-enrichment';
import { readOpenCodeLaunchEvidence } from './opencode-launch-evidence';

const DEFAULT_ACP_SESSION_TITLE = /^(new session\s*[.…]*|acp(?: session)?)$/i;

interface SessionMeta {
  add: number;
  del: number;
  dir: string;
  parentId: string | null;
  title: string;
}

interface SessionRow {
  directory: string | null;
  id: string;
  parent_id: string | null;
  summary_additions: number | null;
  summary_deletions: number | null;
  title: string | null;
}

interface SchemaRow {
  name: unknown;
}
interface MalformedCountRow {
  n: unknown;
  session_id: unknown;
}
interface UnrecognizedTypeRow {
  n: unknown;
  type: unknown;
}
interface MessageRow extends OpenCodeMessageColumnRow {
  id: unknown;
  session_id: string;
}
interface TurnRow {
  message_id: unknown;
  session_id: string;
}
interface ToolCountRow {
  message_id: unknown;
  n: number;
  session_id: string;
}
interface SkillPartRow {
  data: string;
  id?: string;
  message_id: unknown;
  session_id: string;
  time_created?: unknown;
}

export interface OpenCodeCollectionResult {
  /** The dated launches of the parent sessions read in this pass (ADR 0111); not report data. */
  launchEvidence: SessionLaunchEvidence[];
  observationCompleteness: SkillObservationCollectionCompleteness;
  /**
   * A new fact drawn from the collection source this collector already reads —
   * not a new collection source. The source vocabulary is unchanged.
   */
  observations: SkillObservation[];
  /**
   * Sessions read from the OpenCode databases in this pass whose only
   * usage-bearing messages belong to a provider another harness records (ADR
   * 0090: `claude-agent`, counted by the Claude collector). They are positively
   * observed and deliberately not OpenCode usage rows; the store retires a row
   * it previously held for them. Never an id that is merely absent or
   * unreadable, never an id whose session had a record rejected in this pass
   * (the rejected record may be the usage that makes it an OpenCode row), and
   * never an id that this pass also emits as a row. The row cache carries the
   * retirements with the rows, so a warm pass declares the same ones as the
   * cold pass that produced them: a retirement the store missed (an aborted or
   * failed first import) is declared again rather than lost.
   */
  retiredSourceSessionIds: string[];
  rows: CollectorRow[];
  warnings: LocalHistoryWarning[];
}

// Bumped to 12 for the skill-observation stream: an entry written by version 11
// carries rows but no observations, and reusing it would report a machine with
// history as a machine that has never invoked a skill.
// Rows include calculated costs; invalidate them when newly priced models land.
// Bumped to 14 for the `session_v2` storage: an entry written by version 13 was
// read from the legacy tables only and misses every session since the migration.
// Bumped to 15 for cross-harness ownership (ADR 0090): an entry written by
// version 14 counts `claude-agent` messages that the Claude collector also counts.
// Bumped to 16 because a migrated message is now read from its legacy record:
// an entry written by version 15 took the `session_message` copy, whose
// `time.completed` is the migration instant, and dated legacy sessions wrongly.
// Bumped to 17 because an entry now carries the retirements declared with its
// rows: an entry written by version 16 has none, and a warm pass served from
// it would never re-declare a retirement the store missed.
// Bumped to 18 because a legacy `message` row that is not valid JSON now counts
// as a lost record of its session: an entry written by version 17 may have
// retired such a session on the rows that did decode.
// Bumped to 19 because GPT-6.2 Sol now has a price: an entry written by version 18
// holds its rows unpriced, and a warm pass would keep serving them so.
// Bumped to 20 for the one collection cache entry contract (plan 146 packet F): an
// entry is `{ fingerprint, reading }`, the reading holds the read's warnings, and the
// database's fingerprint is read through the history storage. This branch first took
// 19 for that layout, and main took 19 for the GPT-6.2 Sol re-cost; 20 retires the
// version 19 entries this branch wrote, which hold the new layout with that model's
// rows unpriced (an entry main wrote at 19 has the older layout and never revives as
// a hit). The same raise carries the reading's
// `unrecognizedRecords` and `unrecognizedTypes` (plan 159 packet D): no released code
// wrote a version 20 file without them.
// Version 21 repriced cached rows for the December 13 catalog update.
// Version 22 includes summarisation calls recorded on v2 compaction messages.
// Version 23 carries the launch evidence of the parent sessions with the rows.
const OPENCODE_DB_CACHE_VERSION = 23;
const OPENCODE_DB_CACHE_FILE = 'opencode-db-cache.json';
// Observations are tens to hundreds; the bound guards a corrupt database, not
// ordinary volume.
export const MAX_OPENCODE_SKILL_PARTS = 100_000;

/**
 * Testing override for the skill-part read budget. The production bound guards
 * a corrupt database rather than ordinary volume, so exercising the truncation
 * path honestly would mean writing 100k rows. Lowering the bound instead keeps
 * the test about the behaviour — detect the bound, flag it, carry the flag
 * through the cache — rather than about SQLite throughput.
 *
 * Follows the store's `set*FaultInjectorForTesting` precedent: an explicit,
 * named seam rather than a mock of the collector.
 */
let openCodeSkillPartLimitOverride: number | null = null;

export const setOpenCodeSkillPartLimitForTesting = (limit: number | null): void => {
  if (limit !== null && !(Number.isSafeInteger(limit) && limit > 0)) {
    throw new Error('OpenCode skill part limit override must be a positive safe integer or null');
  }
  openCodeSkillPartLimitOverride = limit;
};

const openCodeSkillPartLimit = (): number => openCodeSkillPartLimitOverride ?? MAX_OPENCODE_SKILL_PARTS;

/**
 * The two OpenCode schemas (see `OPENCODE_SCHEMA_SQL`). Message reads project
 * only the metric columns: an assistant payload in the current schema carries
 * the whole reasoning, text and tool state of the message in `data.content`,
 * which is hundreds of megabytes over a year of history and is never needed for
 * a usage row. Content is scanned only by the tool-count and skill queries,
 * which aggregate it in SQL.
 */
export const OPENCODE_LEGACY_SESSION_SQL =
  'SELECT id, parent_id, title, directory, summary_additions, summary_deletions FROM session';
export const OPENCODE_LEGACY_TOOL_COUNT_SQL = `SELECT session_id, message_id, count(*) n FROM part WHERE ${OPENCODE_TOOL_PART_PREDICATE} GROUP BY session_id, message_id`;
// One over the bound, so hitting it is detectable rather than silent.
export const openCodeLegacySkillPartSql = (limit: number) =>
  `SELECT id, message_id, session_id, time_created, data FROM part WHERE ${OPENCODE_SKILL_PART_PREDICATE} ORDER BY session_id, time_created, id LIMIT ${limit + 1}`;
export const OPENCODE_LEGACY_TURN_SQL = `SELECT m.session_id, m.id AS message_id FROM message m JOIN part p ON p.message_id = m.id WHERE json_valid(m.data) AND json_valid(p.data) AND json_extract(m.data, '$.role') = 'user' AND ${OPENCODE_DIRECT_USER_PART_PREDICATE} GROUP BY m.session_id, m.id`;
export const OPENCODE_LEGACY_MESSAGE_SQL = `SELECT id, session_id, json_extract(data, '$.role') AS role, ${OPENCODE_MESSAGE_METRIC_COLUMNS} FROM message WHERE json_valid(data) AND json_extract(data, '$.role') = 'assistant' ORDER BY session_id, time_created, id`;
// A legacy row keeps its role inside `data`, so a payload that is not valid JSON
// cannot be told from an assistant message: the metric read above filters it out
// and it is counted per session as a lost record, like the session_v2 one below.
export const OPENCODE_LEGACY_MALFORMED_MESSAGE_SQL =
  'SELECT session_id, count(*) n FROM message WHERE NOT json_valid(data) GROUP BY session_id';

export const OPENCODE_V2_SESSION_SQL =
  'SELECT id, parent_id, title, directory, summary_additions, summary_deletions FROM session_v2';
export const OPENCODE_V2_TOOL_COUNT_SQL = `SELECT sm.session_id, sm.id AS message_id, count(*) n FROM session_message sm, json_each(sm.data, '$.content') c WHERE ${OPENCODE_V2_TOOL_CONTENT_PREDICATE} GROUP BY sm.session_id, sm.id`;
export const openCodeV2SkillPartSql = (limit: number) =>
  `SELECT sm.id AS message_id, sm.session_id, sm.time_created, c.value AS data FROM session_message sm, json_each(sm.data, '$.content') c WHERE ${OPENCODE_V2_SKILL_CONTENT_PREDICATE} ORDER BY sm.session_id, sm.time_created, sm.id, c.key LIMIT ${limit + 1}`;
// Synthetic and system inputs have their own `type`, so every `user` row is a
// direct prompt; the legacy schema needs the part predicate for the same cut.
export const OPENCODE_V2_TURN_SQL = "SELECT session_id, id AS message_id FROM session_message WHERE type = 'user'";
export const OPENCODE_V2_MESSAGE_SQL = `
SELECT id, session_id, 'assistant' AS role, ${OPENCODE_MESSAGE_METRIC_COLUMNS}
FROM session_message
WHERE type IN ('assistant', 'compaction') AND json_valid(data)
  AND (type != 'compaction' OR (${OPENCODE_V2_COMPACTION_METRICS}))
ORDER BY session_id, time_created, id`;
// An unreadable payload can hide usage. Only absent or null compaction counters denote
// a marker. Count losses per session so they cannot cause a retirement.
export const OPENCODE_V2_MALFORMED_MESSAGE_SQL = `
SELECT session_id, count(*) n FROM session_message
WHERE type IN ('assistant', 'compaction') AND CASE
  WHEN NOT json_valid(data) THEN 1
  WHEN type = 'compaction' THEN json_type(data, '$.tokens') != 'null' AND NOT (${OPENCODE_V2_COMPACTION_METRICS})
  ELSE 0 END
GROUP BY session_id`;

/** Every legacy `message` role this collector knows: both are read (usage, turns). */
const OPENCODE_KNOWN_LEGACY_ROLES: ReadonlySet<string> = new Set(['assistant', 'user']);

/** Every `session_message` type this collector knows. */
const OPENCODE_KNOWN_V2_TYPES: ReadonlySet<string> = new Set([
  // Read: usage and turns.
  'assistant',
  'compaction',
  'user',
  // Not read, and without tokens or cost.
  'idle',
  'synthetic',
  'system',
  'model-switched',
  'agent-switched',
]);

const sqlStringList = (values: ReadonlySet<string>): string => [...values].map((value) => `'${value}'`).join(', ');

// One grouped count of the records whose type (legacy: role) is not in the known set, so a
// format change shows up instead of passing silently (plan 159 design decision 4). An invalid
// legacy payload is counted as a lost record above, not here.
export const OPENCODE_LEGACY_UNRECOGNIZED_ROLE_SQL = `SELECT json_extract(data, '$.role') AS type, count(*) n FROM message WHERE json_valid(data) AND (json_extract(data, '$.role') IS NULL OR json_extract(data, '$.role') NOT IN (${sqlStringList(OPENCODE_KNOWN_LEGACY_ROLES)})) GROUP BY 1`;
export const OPENCODE_V2_UNRECOGNIZED_TYPE_SQL = `SELECT type, count(*) n FROM session_message WHERE type IS NULL OR type NOT IN (${sqlStringList(OPENCODE_KNOWN_V2_TYPES)}) GROUP BY type`;

interface OpenCodeTableSet {
  kind: OpenCodeSchemaKind;
  /** Per-session count of message rows the metric read excluded as invalid JSON. */
  malformedMessageSql: string;
  messageSql: string;
  sessionSql: string;
  skillPartSql: (limit: number) => string;
  toolCountSql: string;
  turnSql: string;
  /** Count per type (legacy: role) of the message rows of a type this collector does not know. */
  unrecognizedTypeSql: string;
}

const OPENCODE_V2_TABLES: OpenCodeTableSet = {
  kind: 'v2',
  malformedMessageSql: OPENCODE_V2_MALFORMED_MESSAGE_SQL,
  messageSql: OPENCODE_V2_MESSAGE_SQL,
  sessionSql: OPENCODE_V2_SESSION_SQL,
  skillPartSql: openCodeV2SkillPartSql,
  toolCountSql: OPENCODE_V2_TOOL_COUNT_SQL,
  turnSql: OPENCODE_V2_TURN_SQL,
  unrecognizedTypeSql: OPENCODE_V2_UNRECOGNIZED_TYPE_SQL,
};

const OPENCODE_LEGACY_TABLES: OpenCodeTableSet = {
  kind: 'legacy',
  malformedMessageSql: OPENCODE_LEGACY_MALFORMED_MESSAGE_SQL,
  messageSql: OPENCODE_LEGACY_MESSAGE_SQL,
  sessionSql: OPENCODE_LEGACY_SESSION_SQL,
  skillPartSql: openCodeLegacySkillPartSql,
  toolCountSql: OPENCODE_LEGACY_TOOL_COUNT_SQL,
  turnSql: OPENCODE_LEGACY_TURN_SQL,
  unrecognizedTypeSql: OPENCODE_LEGACY_UNRECOGNIZED_ROLE_SQL,
};

const OPENCODE_TABLE_SETS: Record<OpenCodeSchemaKind, OpenCodeTableSet> = {
  legacy: OPENCODE_LEGACY_TABLES,
  v2: OPENCODE_V2_TABLES,
};

const optionalId = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);

interface OpenCodeDatabaseFacts {
  factsBySession: Map<string, OpenCodeMessageFact[]>;
  /** Assistant messages of a foreign-owned provider; their tool calls are that harness's too. */
  foreignMessageIds: Set<string>;
  launchEvidence: SessionLaunchEvidence[];
  meta: Map<string, SessionMeta>;
  rejectedMetricRecords: number;
  /**
   * Sessions with at least one rejected record in this read. What was lost may
   * be the usage that makes the session an OpenCode row, so none of them is
   * retired on the records that did decode (ADR 0089: retire on a positive
   * observation only, never on a parse failure).
   */
  rejectedSessionIds: Set<string>;
  skillPartRows: SkillPartRow[];
  skillPartsTruncated: boolean;
  toolCount: Map<string, number>;
  turnCount: Map<string, number>;
  /** Message rows of a type (legacy: role) this collector does not know, over every schema read. */
  unrecognizedRecords: number;
  unrecognizedTypes: string[];
}

const unrecognizedTypeCharacters = /[^a-zA-Z0-9._-]/g;

/** A type read from the database, reduced to the bounded name a warning may carry; null when nothing is left. */
const unrecognizedTypeName = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const name = value.replace(unrecognizedTypeCharacters, '-').slice(0, 64);
  return name.length > 0 ? name : null;
};

/** Adds one schema's grouped count of unknown message types to the facts; a count that does not parse is one record. */
const countUnrecognizedRecords = (facts: OpenCodeDatabaseFacts, rows: readonly UnrecognizedTypeRow[]): void => {
  for (const row of rows) {
    const count = parseNonNegativeSafeInteger(row.n);
    facts.unrecognizedRecords += count.ok ? count.value : 1;
    const name = unrecognizedTypeName(row.type);
    if (name !== null) {
      keepUnrecognizedTypeNames(facts.unrecognizedTypes, [name], MAX_UNRECOGNIZED_DATABASE_TYPES);
    }
  }
};

const readOpenCodeDatabaseFacts = (
  db: LocalHistoryDatabase,
  dbPath: string,
  source: 'live' | 'stable',
): Effect.Effect<OpenCodeDatabaseFacts, LocalHistoryError> =>
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  Effect.gen(function* () {
    const schemaRows = yield* withPerfSpan(
      'aiUsage.collect.opencode.db.query.schema',
      db.all<SchemaRow>(OPENCODE_SCHEMA_SQL),
      (rows) => ({ db: source, rows: rows.length }),
    );
    const tables = new Set(schemaRows.flatMap((row) => (typeof row.name === 'string' ? [row.name] : [])));
    const tableSets = openCodeSchemaKinds(tables).map((kind) => OPENCODE_TABLE_SETS[kind]);
    if (tableSets.length === 0) {
      return yield* Effect.fail(openCodeSchemaError(dbPath, tables));
    }

    const facts: OpenCodeDatabaseFacts = {
      factsBySession: new Map(),
      foreignMessageIds: new Set(),
      launchEvidence: [],
      meta: new Map(),
      rejectedMetricRecords: 0,
      rejectedSessionIds: new Set(),
      skillPartRows: [],
      skillPartsTruncated: false,
      toolCount: new Map(),
      turnCount: new Map(),
      unrecognizedRecords: 0,
      unrecognizedTypes: [],
    };
    /** One rejected record; attributed to its session when the record names one. */
    const reject = (sessionId: unknown, records = 1): void => {
      facts.rejectedMetricRecords += records;
      if (typeof sessionId === 'string' && sessionId.length > 0) {
        facts.rejectedSessionIds.add(sessionId);
      }
    };
    // The legacy tables are read first (`openCodeSchemaKinds`): a message present
    // in both is the original there and a migration copy with a stamped
    // `time.completed` in `session_message`.
    const claims = createOpenCodeMessageClaims();
    const limit = openCodeSkillPartLimit();

    for (const tableSet of tableSets) {
      const span = (name: string) => `aiUsage.collect.opencode.db.query.${name}`;
      const isCurrent = tableSet.kind === 'v2';
      const claim = claims.beginSchema();

      const sessionRows = yield* withPerfSpan(span('sessions'), db.all<SessionRow>(tableSet.sessionSql), (rows) => ({
        db: source,
        rows: rows.length,
        schema: tableSet.kind,
      }));
      for (const row of sessionRows) {
        const additions = parseOptionalNonNegativeSafeInteger(row.summary_additions);
        const deletions = parseOptionalNonNegativeSafeInteger(row.summary_deletions);
        if (!(typeof row.id === 'string' && additions.ok && deletions.ok)) {
          reject(row.id);
          continue;
        }
        // The current schema's row describes the session as it is now, so it
        // replaces the legacy row read before it.
        if (!isCurrent && facts.meta.has(row.id)) {
          continue;
        }
        facts.meta.set(row.id, {
          parentId: row.parent_id || null,
          title: row.title || '',
          dir: row.directory || '',
          add: additions.value,
          del: deletions.value,
        });
      }

      const messageRows = yield* withPerfSpan(span('messages'), db.all<MessageRow>(tableSet.messageSql), (rows) => ({
        db: source,
        rows: rows.length,
        schema: tableSet.kind,
      }));
      yield* withPerfSpan(
        'aiUsage.collect.opencode.parse.messages',
        // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
        Effect.sync(() => {
          let tokenRows = 0;
          let skippedRows = 0;
          for (const row of messageRows) {
            if (!claim(optionalId(row.id))) {
              skippedRows++;
              continue;
            }
            const decoded = decodeOpenCodeMessageColumns(row);
            if (decoded.kind === 'ignored') {
              continue;
            }
            if (decoded.kind === 'invalid') {
              reject(row.session_id);
              continue;
            }
            tokenRows++;
            facts.factsBySession.getOrInsertComputed(row.session_id, () => []).push(decoded.value);
            const messageId = optionalId(row.id);
            if (messageId !== null && isOpenCodeForeignUsageProvider(decoded.value.providerId)) {
              facts.foreignMessageIds.add(messageId);
            }
          }
          return { skippedRows, tokenRows };
        }),
        (result) => ({
          db: source,
          rows: messageRows.length,
          schema: tableSet.kind,
          sessions: facts.factsBySession.size,
          skippedRows: result.skippedRows,
          tokenRows: result.tokenRows,
        }),
      );
      const malformedRows = yield* withPerfSpan(
        span('malformedMessages'),
        db.all<MalformedCountRow>(tableSet.malformedMessageSql),
        (rows) => ({ db: source, rows: rows.length, schema: tableSet.kind }),
      );
      for (const row of malformedRows) {
        const malformed = parseOptionalNonNegativeSafeInteger(row.n);
        // A count that does not parse is itself one unreadable record.
        reject(row.session_id, malformed.ok ? malformed.value : 1);
      }
      countUnrecognizedRecords(
        facts,
        yield* withPerfSpan(
          span('unrecognizedTypes'),
          db.all<UnrecognizedTypeRow>(tableSet.unrecognizedTypeSql),
          (rows) => ({ db: source, rows: rows.length, schema: tableSet.kind }),
        ),
      );

      const turnRows = yield* withPerfSpan(span('turnCounts'), db.all<TurnRow>(tableSet.turnSql), (rows) => ({
        db: source,
        rows: rows.length,
        schema: tableSet.kind,
      }));
      for (const row of turnRows) {
        if (typeof row.session_id !== 'string') {
          reject(row.session_id);
          continue;
        }
        if (claim(optionalId(row.message_id))) {
          facts.turnCount.set(row.session_id, (facts.turnCount.get(row.session_id) ?? 0) + 1);
        }
      }

      const toolRows = yield* withPerfSpan(span('toolCounts'), db.all<ToolCountRow>(tableSet.toolCountSql), (rows) => ({
        db: source,
        rows: rows.length,
        schema: tableSet.kind,
      }));
      for (const row of toolRows) {
        const count = parseOptionalNonNegativeSafeInteger(row.n);
        if (!(typeof row.session_id === 'string' && count.ok)) {
          reject(row.session_id);
          continue;
        }
        const toolMessageId = optionalId(row.message_id);
        // A foreign-owned message's tool calls are in that harness's transcript too.
        if (claim(toolMessageId) && !(toolMessageId !== null && facts.foreignMessageIds.has(toolMessageId))) {
          facts.toolCount.set(row.session_id, (facts.toolCount.get(row.session_id) ?? 0) + count.value);
        }
      }

      // A narrowing of the tool read above, not a second read of the same
      // table for a different purpose. The read asks for one row past the
      // bound purely to detect the bound.
      const skillRows = yield* withPerfSpan(
        span('skillParts'),
        db.all<SkillPartRow>(tableSet.skillPartSql(limit)),
        (rows) => ({ db: source, rows: rows.length, schema: tableSet.kind }),
      );
      facts.skillPartsTruncated ||= skillRows.length > limit;
      for (const row of skillRows.slice(0, limit)) {
        if (claim(optionalId(row.message_id))) {
          facts.skillPartRows.push(row);
        }
      }
    }

    // Facts from both schemas interleave within a session; the summary reads
    // model chronology from their order.
    for (const sessionFacts of facts.factsBySession.values()) {
      sessionFacts.sort(
        (left, right) => (left.createdMs ?? Number.MAX_SAFE_INTEGER) - (right.createdMs ?? Number.MAX_SAFE_INTEGER),
      );
    }
    if (facts.skillPartRows.length > limit) {
      facts.skillPartsTruncated = true;
      facts.skillPartRows.length = limit;
    }
    facts.launchEvidence = yield* withPerfSpan(
      'aiUsage.collect.opencode.db.query.launches',
      readOpenCodeLaunchEvidence(db, tables, facts.meta),
      (evidence) => ({ db: source, parents: evidence.length }),
    );
    return facts;
  });

/** One read of one OpenCode database: everything the cache entry of that database holds. */
const readOpenCodeDatabase = (
  dbPath: string,
  storage: LocalHistoryStorage,
  source: 'live' | 'stable',
): Effect.Effect<CountedDatabaseReading, LocalHistoryError, never> =>
  withPerfSpan(
    'aiUsage.collect.opencode.db.read',
    Effect.gen(function* () {
      const facts = yield* Effect.acquireUseRelease(
        withPerfSpan('aiUsage.collect.opencode.db.open', storage.openDatabase(dbPath), () => ({ db: source })),
        (db) => readOpenCodeDatabaseFacts(db, dbPath, source),
        (db) => db.close,
      );
      const { meta, toolCount, turnCount } = facts;
      let { rejectedMetricRecords } = facts;

      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
      const provLabel = (providerId: string, cost: number, costKnown: boolean) => {
        if (providerId === 'openai') {
          if (!costKnown) {
            return 'OpenAI via OpenCode';
          }
          return cost > 0 ? 'OpenAI API' : 'Codex sub (OC)';
        }
        // `claude-agent` never reaches here: its usage is the Claude collector's
        // (ADR 0090), so it is partitioned out before the dominant provider is chosen.
        if (providerId === 'anthropic') {
          return 'Anthropic API';
        }
        if (providerId === 'opencode') {
          return 'OpenCode Zen';
        }
        if (providerId === 'opencode-go') {
          return 'OpenCode Go';
        }
        if (providerId === 'cursor') {
          return 'via Cursor (OC)';
        }
        return providerId;
      };

      const retiredSourceSessionIds: string[] = [];
      const sessions = yield* withPerfSpan(
        'aiUsage.collect.opencode.mapSessions',
        // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
        Effect.sync(() => {
          const mappedSessions: CollectedSession[] = [];
          const vcsByDirectory = new Map<string, SessionVcsContext | undefined>();
          const vcsForDirectory = (directory: string): SessionVcsContext | undefined => {
            if (vcsByDirectory.has(directory)) {
              return vcsByDirectory.get(directory);
            }
            const repository = readLocalGitRepository(directory || null);
            const vcs = repository
              ? parseSessionVcsContext({
                  branches: [],
                  headCommit: null,
                  partial: false,
                  pullRequests: [],
                  repository,
                })
              : undefined;
            vcsByDirectory.set(directory, vcs);
            return vcs;
          };
          for (const [sid, sessionFacts] of facts.factsBySession) {
            const { foreign, owned } = partitionOpenCodeUsageFacts(sessionFacts);
            if (owned.length === 0) {
              // Every usage-bearing message that decoded belongs to another
              // harness: the session is observed, and deliberately not an
              // OpenCode usage row. Unless a record of it was rejected: the
              // lost record may be the OpenCode usage, and a parse failure is
              // never grounds to retire a stored row.
              if (!facts.rejectedSessionIds.has(sid)) {
                retiredSourceSessionIds.push(sid);
              }
              continue;
            }
            const summary = buildOpenCodeProjectionSummary(owned);
            if (!summary) {
              rejectedMetricRecords++;
              continue;
            }
            const sessionMeta = meta.get(sid);
            const tokens = {
              in: summary.tokens.input,
              out: summary.tokens.output,
              cr: summary.tokens.cacheRead,
              cw: summary.tokens.cacheWrite,
            };
            const title = classifyOpenCodeTitle(sessionMeta?.title ?? null, sid);
            const sourcePath = sessionMeta?.dir ?? null;
            const vcs = vcsForDirectory(sourcePath ?? '');
            mappedSessions.push({
              source: {
                harnessKey: 'opencode',
                sourceSessionId: sid,
                ...(sessionMeta?.parentId ? { parentSourceSessionId: sessionMeta.parentId } : {}),
                sourcePath,
                ...(vcs ? { vcs } : {}),
              },
              projectPath: sessionMeta?.dir ?? null,
              date: summary.startMs === null ? null : new Date(summary.startMs),
              endDate: summary.endMs === null ? null : new Date(summary.endMs),
              ...(sessionMeta?.parentId
                ? { origin: 'subagent' as const }
                : { originProvenance: 'origin-absent' as const }),
              provider: provLabel(
                summary.dominantProviderId,
                summary.providerCosts.get(summary.dominantProviderId) ?? 0,
                summary.providerCostsKnown.get(summary.dominantProviderId) ?? false,
              ),
              name: title.name,
              titleSource: title.source,
              model: `${summary.dominantProviderId}/${summary.dominantModelId}`,
              models: summary.models,
              modelSegments: summary.modelSegments,
              pricingModel: summary.dominantModelId,
              project: base(sessionMeta?.dir),
              tokens,
              cost: actualCost(summary.reportedCostKnown ? summary.reportedCost : null),
              costApprox: summary.costApprox,
              costKnown: summary.costKnown,
              calls: summary.calls,
              durationMs: summary.durationMs,
              // Foreign-owned turns leave the row a lower bound of the session's
              // activity; the "≥" marker is the existing way to say so.
              partial: summary.partial || foreign.length > 0,
              turns: turnCount.get(sid) || 0,
              tools: toolCount.get(sid) || 0,
              linesAdded: sessionMeta?.add ?? null,
              linesDeleted: sessionMeta?.del ?? null,
            });
          }
          return mappedSessions.map(sessionToUsageRow);
        }),
        (rows) => ({ db: source, rows: rows.length, sessions: rows.length }),
      );
      const skillObservations = yield* withPerfSpan(
        'aiUsage.collect.opencode.parse.skillParts',
        Effect.sync(() => {
          const decoded: SkillObservation[] = [];
          let rejected = 0;
          for (const row of facts.skillPartRows) {
            const observation = decodeOpenCodeSkillPart({ ...row, projectPath: meta.get(row.session_id)?.dir ?? null });
            if (observation) {
              decoded.push(observation);
            } else {
              // A row that matched the skill predicate but would not decode.
              // Counted on its own channel: this is a skill-transcript shape
              // change, not a corrupted token count.
              rejected += 1;
            }
          }
          return { observations: decoded, rejected, truncated: facts.skillPartsTruncated };
        }),
        (result) => ({
          db: source,
          observations: result.observations.length,
          rejected: result.rejected,
          truncated: result.truncated,
        }),
      );

      return {
        ...skillObservations,
        launchEvidence: facts.launchEvidence,
        rejectedMetricRecords,
        retiredSourceSessionIds,
        rows: sessions,
        unrecognizedRecords: facts.unrecognizedRecords,
        unrecognizedTypes: facts.unrecognizedTypes,
        warnings: [],
      };
    }),
    (result) => ({ db: source, observations: result?.observations.length ?? 0, rows: result?.rows.length ?? 0 }),
  );

/**
 * One OpenCode database through the collection cache. A hit carries the retirements declared with its rows:
 * the store retirement is idempotent, and re-declaring them covers a first pass whose import never reached it.
 */
const collectFromDb = (
  dbPath: string,
  storage: LocalHistoryStorage,
  source: 'live' | 'stable',
  cache: CollectionCache<CountedDatabaseReading>,
): Effect.Effect<CountedDatabaseReading | null, LocalHistoryError, never> =>
  withPerfSpan(
    'aiUsage.collect.opencode.db',
    Effect.gen(function* () {
      const exists = yield* withPerfSpan(
        'aiUsage.collect.opencode.db.exists',
        storage.exists(dbPath).pipe(Effect.catch(() => Effect.succeed(false))),
        (value) => ({ db: source, exists: value }),
      );
      // No database at this path: nothing to read, which the pass tells apart from an empty reading.
      if (!exists) {
        return null;
      }
      return yield* cache.resolve(
        dbPath,
        databaseFingerprint(storage, dbPath),
        Effect.map(readOpenCodeDatabase(dbPath, storage, source), (reading) => ({ cacheable: true, reading })),
      );
    }),
    (result) => ({ db: source, observations: result?.observations.length ?? 0, rows: result?.rows.length ?? 0 }),
  );

export const classifyOpenCodeTitle = (
  title: string | null,
  sessionId: string,
): { name: string; source: TitleSource } => {
  const normalized = title?.trim().replace(/\s+/g, ' ') ?? '';
  if (!normalized) {
    return { name: sessionId.slice(0, 10), source: 'id' };
  }
  if (DEFAULT_ACP_SESSION_TITLE.test(normalized)) {
    return { name: normalized.toLowerCase().startsWith('acp') ? 'ACP session' : sessionId.slice(0, 10), source: 'id' };
  }
  return { name: normalized, source: 'ai' };
};

export const collectOpenCodeResult: Effect.Effect<OpenCodeCollectionResult, never, LocalHistoryStorage> = Effect.gen(
  function* () {
    const storage = yield* LocalHistoryStorage;
    const paths = resolvePathCandidates(storage).opencode;
    const cache = yield* withPerfSpan(
      'aiUsage.collect.opencode.cache.read',
      openCollectionCache(storage, {
        fileName: OPENCODE_DB_CACHE_FILE,
        revive: reviveCountedDatabaseReading,
        version: OPENCODE_DB_CACHE_VERSION,
      }),
      (value) => ({ enabled: value.loaded !== null, entries: value.loaded ?? 0 }),
    );
    const seen = new Set<string>();
    const warnings: LocalHistoryWarning[] = [];
    const observations: SkillObservation[] = [];
    // The live and stable databases overlap, so observations are deduplicated on
    // the same identity the store keys on rather than on their session: an
    // observation can belong to a session whose row was already taken from the
    // other database.
    const seenObservations = new Set<string>();
    // One session can launch from both databases' copies of it: its captures are merged.
    const launchCaptures = new Map<string, SessionLaunchEvidence[]>();
    // Retirements are reconciled against rows at the end: a session that one
    // database retires and the other emits as a row has owned usage, so the
    // row wins.
    const retired = new Set<string>();
    let rejectedMetricRecords = 0;
    let rejectedObservations = 0;
    let databaseReadIncomplete = false;
    // Whether any database was there to read: without one, a refused cache costs the pass nothing.
    let databasesPresent = false;
    let observationsTruncated = false;
    let unrecognizedRecords = 0;
    const unrecognizedTypes: string[] = [];
    const appendRows = (target: CollectorRow[], result: CountedDatabaseReading) => {
      warnings.push(...result.warnings);
      rejectedMetricRecords += result.rejectedMetricRecords;
      unrecognizedRecords += result.unrecognizedRecords;
      keepUnrecognizedTypeNames(unrecognizedTypes, result.unrecognizedTypes, MAX_UNRECOGNIZED_DATABASE_TYPES);
      rejectedObservations += result.rejected;
      observationsTruncated ||= result.truncated;
      for (const sessionId of result.retiredSourceSessionIds) {
        retired.add(sessionId);
      }
      for (const evidence of result.launchEvidence) {
        launchCaptures.getOrInsertComputed(evidence.parentSourceSessionId, () => []).push(evidence);
      }
      for (const row of result.rows) {
        const sessionId = row.source?.sourceSessionId;
        if (sessionId && seen.has(sessionId)) {
          continue;
        }
        if (sessionId) {
          seen.add(sessionId);
        }
        target.push(row);
      }
      for (const observation of result.observations) {
        const identity = skillObservationIdentity(observation);
        if (seenObservations.has(identity)) {
          continue;
        }
        seenObservations.add(identity);
        observations.push(observation);
      }
    };

    const liveRows: CollectorRow[] = [];
    for (const dbPath of paths.liveDb) {
      const result = yield* collectFromDb(dbPath, storage, 'live', cache).pipe(
        Effect.match({
          onFailure: (error) => ({ _tag: 'failure' as const, error }),
          onSuccess: (collected) => ({ _tag: 'success' as const, result: collected }),
        }),
      );
      if (result._tag === 'failure') {
        databasesPresent = true;
        databaseReadIncomplete = true;
        warnings.push(
          localHistoryWarningFromError(result.error, {
            harness: 'opencode',
            message: 'Failed to read OpenCode live database',
          }),
        );
      } else if (result.result !== null) {
        databasesPresent = true;
        appendRows(liveRows, result.result);
      }
    }

    const stableRows: CollectorRow[] = [];
    for (const dbPath of paths.stableDb) {
      const result = yield* collectFromDb(dbPath, storage, 'stable', cache).pipe(
        Effect.match({
          onFailure: (error) => ({ _tag: 'failure' as const, error }),
          onSuccess: (collected) => ({ _tag: 'success' as const, result: collected }),
        }),
      );
      if (result._tag === 'failure') {
        databasesPresent = true;
        databaseReadIncomplete = true;
        warnings.push(
          localHistoryWarningFromError(result.error, {
            harness: 'opencode',
            message: 'Failed to read OpenCode stable database',
          }),
        );
      } else if (result.result !== null) {
        databasesPresent = true;
        appendRows(stableRows, result.result);
      }
    }

    const persisted = yield* withPerfSpan('aiUsage.collect.opencode.cache.write', cache.persist, (value) => ({
      persisted: value,
    }));

    const metricWarning = metricValidationWarning('opencode', rejectedMetricRecords);
    if (metricWarning) {
      warnings.push(metricWarning);
    }
    const observationWarning = skillObservationValidationWarning('opencode', rejectedObservations);
    if (observationWarning) {
      warnings.push(observationWarning);
    }
    if (observationsTruncated) {
      warnings.push(skillObservationTruncationWarning('opencode', openCodeSkillPartLimit()));
    }
    // One cache for every database: one warning per pass when it could not be read or saved, and only
    // when a database was there to read again.
    const cacheWarning = databasesPresent ? collectionCacheWarning('opencode', persisted) : null;
    if (cacheWarning) {
      warnings.push(cacheWarning);
    }
    // Last: nothing collected depends on these records (plan 159 design decision 2).
    const unrecognizedWarning = unrecognizedHistoryRecordWarning('opencode', unrecognizedRecords, unrecognizedTypes);
    if (unrecognizedWarning) {
      warnings.push(unrecognizedWarning);
    }
    return {
      launchEvidence: [...launchCaptures.values()].flatMap(([first, ...others]) =>
        first === undefined ? [] : [mergeSessionLaunchEvidence(first, others)],
      ),
      observationCompleteness: {
        exposure: { rejected: 0, truncated: false },
        invocation: { rejected: rejectedObservations, truncated: observationsTruncated || databaseReadIncomplete },
      },
      observations,
      retiredSourceSessionIds: [...retired].filter((sessionId) => !seen.has(sessionId)).sort(),
      rows: [...liveRows, ...stableRows],
      warnings,
    };
  },
);
