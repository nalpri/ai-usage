import type { LocalHistoryError } from '@ai-usage/local-machine/errors';
import type { LocalHistoryDatabase } from '@ai-usage/local-machine/local-history';
import {
  type OpenCodeLaunchRow,
  openCodeLaunchesFromRows,
  openCodeLaunchQueries,
} from '@ai-usage/local-machine/opencode-launches';
import { createOpenCodeMessageClaims, openCodeSchemaKinds } from '@ai-usage/local-machine/opencode-schema';
import { nativeLaunchEvidence, type SessionLaunchEvidence } from '@ai-usage/report-core/session-lineage';
import { Effect } from 'effect';

/** Guards a corrupt database, not ordinary volume: a year of history holds hundreds of launches. */
const MAX_OPENCODE_LAUNCH_ROWS = 100_000;

const childrenByParentId = (sessions: ReadonlyMap<string, { readonly parentId: string | null }>) => {
  const children = new Map<string, string[]>();
  for (const [sessionId, { parentId }] of sessions) {
    if (parentId !== null && parentId !== sessionId) {
      children.getOrInsertComputed(parentId, () => []).push(sessionId);
    }
  }
  return children;
};

const optionalText = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** Every launch row of the database by launching session, a message migrated to the current schema read once. */
const readLaunchRows = (db: LocalHistoryDatabase, tables: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const rowsByParent = new Map<string, OpenCodeLaunchRow[]>();
    let truncated = false;
    const claims = createOpenCodeMessageClaims();
    for (const kind of openCodeSchemaKinds(tables)) {
      const claim = claims.beginSchema();
      for (const sql of openCodeLaunchQueries(kind, tables, 'every-parent')) {
        const rows = yield* db.all<OpenCodeLaunchRow>(sql, [MAX_OPENCODE_LAUNCH_ROWS]);
        truncated ||= rows.length >= MAX_OPENCODE_LAUNCH_ROWS;
        for (const row of rows) {
          const parentId = optionalText(row.session_id);
          if (parentId !== null && claim(optionalText(row.message_id))) {
            rowsByParent.getOrInsertComputed(parentId, () => []).push(row);
          }
        }
      }
    }
    return { rowsByParent, truncated };
  });

/**
 * The dated launches of every session that has a child (ADR 0111). A database without any child session is not
 * scanned. A parent is partial when the read hit its bound, a call could not be read or named no child, or a
 * child the database lists has no launch.
 */
export const readOpenCodeLaunchEvidence = (
  db: LocalHistoryDatabase,
  tables: ReadonlySet<string>,
  sessions: ReadonlyMap<string, { readonly parentId: string | null }>,
): Effect.Effect<SessionLaunchEvidence[], LocalHistoryError> =>
  Effect.gen(function* () {
    const childrenByParent = childrenByParentId(sessions);
    if (childrenByParent.size === 0) {
      return [];
    }
    const { rowsByParent, truncated } = yield* readLaunchRows(db, tables);
    return [...childrenByParent].flatMap(([parentId, children]) => {
      const { launches, rejected } = openCodeLaunchesFromRows(parentId, rowsByParent.get(parentId) ?? []);
      const launched = new Set(
        launches.flatMap(({ childSourceSessionId, kind }) => (kind === 'spawn' ? [childSourceSessionId] : [])),
      );
      const evidence = nativeLaunchEvidence({
        complete: !truncated && rejected === 0 && children.every((child) => launched.has(child)),
        evidence: 'opencode-task-part',
        launches,
        parentSourceSessionId: parentId,
      });
      return evidence === null ? [] : [evidence];
    });
  });
