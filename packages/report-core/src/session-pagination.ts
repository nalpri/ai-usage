import { fnv1a64 } from './fnv1a64';
import { buildSortedSessionPresentationRows, type SessionPresentationRow } from './session-presentation';

export const CURSOR_PATTERN = /^sq1\.([0-9a-f]{16})\.([0-9a-z]+)$/;

export class SessionQueryCursorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionQueryCursorError';
  }
}

export interface SessionCursorScope {
  cursor: string | null;
  requestFingerprint: string;
  revision: string;
}

const cursorScopeHash = (revision: string, requestFingerprint: string): string =>
  fnv1a64(`${revision}\n${requestFingerprint}`);

export const offsetFromCursor = ({ cursor, revision, requestFingerprint }: SessionCursorScope): number => {
  if (cursor === null) {
    return 0;
  }
  const match = CURSOR_PATTERN.exec(cursor);
  if (!match || match[1] !== cursorScopeHash(revision, requestFingerprint)) {
    throw new SessionQueryCursorError('Session query cursor does not match the requested revision and query');
  }
  const offset = Number.parseInt(match[2] ?? '', 36);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new SessionQueryCursorError('Session query cursor contains an invalid offset');
  }
  return offset;
};

export const nextCursor = (scope: SessionCursorScope, nextOffset: number): string => {
  if (!Number.isSafeInteger(nextOffset) || nextOffset < 0) {
    throw new SessionQueryCursorError('Session query cursor offset must be a non-negative safe integer');
  }
  return `sq1.${cursorScopeHash(scope.revision, scope.requestFingerprint)}.${nextOffset.toString(36)}`;
};

/** Check scope before projecting rows. Only an extra item warrants a cursor. */
export const sessionPageWindow = (scope: SessionCursorScope, pageSize: number) => {
  const offset = offsetFromCursor(scope);
  return <T>(items: T[]) => {
    const page = items.slice(offset, offset + pageSize + 1);
    const hasMore = page.length > pageSize;
    return {
      items: hasMore ? page.slice(0, pageSize) : page,
      nextCursor: hasMore ? nextCursor(scope, offset + pageSize) : null,
    };
  };
};

/** Neighbors follow individual sessions in the complete filtered order, across page boundaries. */
export const sessionNeighbors = (
  rows: SessionPresentationRow[],
  sorting: readonly { desc: boolean; id: string }[],
  rowId: string,
) => {
  const sequence = buildSortedSessionPresentationRows(rows, sorting);
  const index = sequence.findIndex((row) => row.rowId === rowId);
  return {
    found: index >= 0,
    next: index >= 0 ? (sequence[index + 1] ?? null) : null,
    previous: index >= 0 ? (sequence[index - 1] ?? null) : null,
  };
};
