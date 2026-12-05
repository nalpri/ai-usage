import { createHash } from 'node:crypto';
import {
  type CodexWorkObservation,
  parseCodexWorkObservation,
  type StoredCodexWorkObservation,
} from '@ai-usage/report-core/codex-work-observation';
import { isRecord } from '@ai-usage/report-core/datasets';
import { normalizeIsoTimestamp } from '@ai-usage/report-core/provider-status';
import { Effect } from 'effect';
import { withUsageStoreReader, withUsageStoreWriter } from './connections';
import { UsageStoreError, usageStoreError, usageStoreReadError } from './errors';
import { decodeStoredJson } from './stored-json';

export const MAX_CODEX_WORK_BATCH = 10_000;
export const MAX_CODEX_WORK_SESSION_FILTER = 500;

export interface ImportCodexWorkObservationsInput {
  /** One existing collector pass; a partial or interrupted pass never establishes absence. */
  readonly collection?: { readonly id: string; readonly phase: 'start' | 'observations' | 'complete' };
  readonly dbPath: string;
  readonly machineId: string;
  readonly observations: readonly unknown[];
  readonly observedAt: string;
}

export interface QueryCodexWorkObservationsInput {
  readonly dbPath: string;
  readonly machineId: string;
  readonly sourceSessionIds: readonly string[];
}

export interface CodexWorkImportResult {
  readonly changed: number;
  readonly rejected: number;
  readonly unchanged: number;
}

export interface CodexWorkQueryResult {
  /** Missing latest-pass membership or an incomplete pass; historical requests remain available. */
  readonly incompleteSessionIds: readonly string[];
  readonly observations: readonly StoredCodexWorkObservation[];
  readonly skipped: number;
}

const CONTROL_CHARACTERS = /\p{Cc}/u;
const validId = (value: string): boolean =>
  value.trim().length > 0 && value.length <= 256 && !CONTROL_CHARACTERS.test(value);

export const importCodexWorkObservations = (
  input: ImportCodexWorkObservationsInput,
): Effect.Effect<CodexWorkImportResult, UsageStoreError> => {
  const observedAt = normalizeIsoTimestamp(input.observedAt);
  if (
    !validId(input.machineId) ||
    observedAt === null ||
    input.observations.length > MAX_CODEX_WORK_BATCH ||
    (input.collection !== undefined &&
      (!(validId(input.collection.id) && ['start', 'observations', 'complete'].includes(input.collection.phase)) ||
        (input.collection.phase !== 'observations' && input.observations.length !== 0)))
  ) {
    return Effect.fail(
      usageStoreError(
        'importCodexWorkObservations',
        input.dbPath,
        'Invalid or over-bound Codex work import',
        'invalid-input',
      ),
    );
  }
  return withUsageStoreWriter(input.dbPath, (db) =>
    Effect.try({
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
      try: () => {
        let changed = 0;
        let unchanged = 0;
        let rejected = 0;
        db.exec('BEGIN IMMEDIATE');
        try {
          const collection = input.collection;
          if (collection?.phase === 'start') {
            db.query(`INSERT INTO codex_work_collection_coverage(machine_id, source_session_id, collection_id, complete)
                VALUES (?, '', ?, 0) ON CONFLICT(machine_id, source_session_id) DO UPDATE SET collection_id = excluded.collection_id, complete = 0`).run(
              input.machineId,
              collection.id,
            );
          }
          for (const candidate of input.observations) {
            const observation = parseCodexWorkObservation(candidate);
            if (observation === null || observation.lastEventAt > observedAt) {
              rejected++;
              continue;
            }
            const json = JSON.stringify(observation);
            const hash = createHash('sha256').update(json).digest('hex');
            const previous = db
              .query(
                'SELECT content_hash, last_event_at FROM codex_work_observations WHERE machine_id = ? AND source_session_id = ?',
              )
              .get(input.machineId, observation.sourceSessionId);
            if (
              collection?.phase === 'observations' &&
              !(
                isRecord(previous) &&
                typeof previous.last_event_at === 'string' &&
                previous.last_event_at > observation.lastEventAt
              )
            ) {
              db.query(`INSERT INTO codex_work_collection_coverage(machine_id, source_session_id, collection_id, complete)
                  SELECT ?, ?, ?, 1 WHERE EXISTS (SELECT 1 FROM codex_work_collection_coverage
                    WHERE machine_id = ? AND source_session_id = '' AND collection_id = ?)
                  ON CONFLICT(machine_id, source_session_id) DO UPDATE SET collection_id = excluded.collection_id, complete = 1`).run(
                input.machineId,
                observation.sourceSessionId,
                collection.id,
                input.machineId,
                collection.id,
              );
            }
            if (
              isRecord(previous) &&
              (previous.content_hash === hash ||
                (typeof previous.last_event_at === 'string' && previous.last_event_at > observation.lastEventAt))
            ) {
              unchanged++;
              continue;
            }
            db.query(`INSERT INTO codex_work_observations (machine_id, source_session_id, observed_at, last_event_at, content_hash, observation_json)
              VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(machine_id, source_session_id) DO UPDATE SET
                observed_at = excluded.observed_at, last_event_at = excluded.last_event_at, content_hash = excluded.content_hash, observation_json = excluded.observation_json`).run(
              input.machineId,
              observation.sourceSessionId,
              observedAt,
              observation.lastEventAt,
              hash,
              json,
            );
            changed++;
          }
          if (collection?.phase === 'complete') {
            db.query(
              "UPDATE codex_work_collection_coverage SET complete = 1 WHERE machine_id = ? AND source_session_id = '' AND collection_id = ?",
            ).run(input.machineId, collection.id);
          }
          db.exec('COMMIT');
          return { changed, unchanged, rejected };
        } catch (cause) {
          db.exec('ROLLBACK');
          throw cause;
        }
      },
      catch: (cause) => usageStoreError('importCodexWorkObservations', input.dbPath, cause, 'storage-failure'),
    }),
  );
};

export const queryCodexWorkObservations = (
  input: QueryCodexWorkObservationsInput,
): Effect.Effect<CodexWorkQueryResult, UsageStoreError> => {
  if (
    !validId(input.machineId) ||
    input.sourceSessionIds.length > MAX_CODEX_WORK_SESSION_FILTER ||
    !input.sourceSessionIds.every(validId)
  ) {
    return Effect.fail(
      usageStoreError(
        'queryCodexWorkObservations',
        input.dbPath,
        'Invalid or over-bound Codex work identity filter',
        'invalid-input',
      ),
    );
  }
  if (input.sourceSessionIds.length === 0) {
    return Effect.succeed({ observations: [], skipped: 0, incompleteSessionIds: [] });
  }
  return withUsageStoreReader(input.dbPath, (db) =>
    Effect.try({
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
      try: () => {
        if (
          !db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'codex_work_observations'").get()
        ) {
          throw usageStoreError(
            'queryCodexWorkObservations',
            input.dbPath,
            'Codex request evidence requires the current store schema',
            'schema-too-old',
          );
        }
        const ids = [...new Set(input.sourceSessionIds)];
        const rows = db
          .query(`SELECT source_session_id, observed_at, observation_json FROM codex_work_observations
          WHERE machine_id = ? AND source_session_id IN (${ids.map(() => '?').join(',')}) ORDER BY source_session_id`)
          .all(input.machineId, ...ids);
        const observations: StoredCodexWorkObservation[] = [];
        let skipped = 0;
        for (const row of rows) {
          const decoded = isRecord(row)
            ? decodeStoredJson(
                'codex_work_observations.observation_json',
                row.observation_json,
                parseCodexWorkObservation,
              )
            : null;
          const observation: CodexWorkObservation | null = decoded?.ok ? decoded.value : null;
          const observedAt =
            isRecord(row) && typeof row.observed_at === 'string' ? normalizeIsoTimestamp(row.observed_at) : null;
          if (
            !isRecord(row) ||
            observation === null ||
            observedAt === null ||
            observation.sourceSessionId !== row.source_session_id ||
            observation.lastEventAt > observedAt
          ) {
            skipped++;
            continue;
          }
          observations.push({ ...observation, machineId: input.machineId, observedAt });
        }
        const complete = new Set<string>();
        if (
          db
            .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'codex_work_collection_coverage'")
            .get()
        ) {
          const members = db
            .query(`SELECT member.source_session_id FROM codex_work_collection_coverage member
              JOIN codex_work_collection_coverage collection ON collection.machine_id = member.machine_id
                AND collection.source_session_id = '' AND collection.collection_id = member.collection_id AND collection.complete = 1
              WHERE member.machine_id = ? AND member.complete = 1 AND member.source_session_id IN (${ids.map(() => '?').join(',')})`)
            .all(input.machineId, ...ids);
          for (const member of members) {
            if (isRecord(member) && typeof member.source_session_id === 'string') {
              complete.add(member.source_session_id);
            }
          }
        }
        const readable = new Set(observations.map((observation) => observation.sourceSessionId));
        return {
          observations,
          skipped,
          incompleteSessionIds: ids.filter((id) => !(complete.has(id) && readable.has(id))),
        };
      },
      catch: (cause) =>
        cause instanceof UsageStoreError
          ? cause
          : usageStoreReadError('queryCodexWorkObservations', input.dbPath, cause),
    }),
  );
};
