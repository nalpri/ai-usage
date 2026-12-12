import type { SessionPresentationRow } from '@ai-usage/report-core/session-query';
import { constructTable, type ExpandedState, type Row } from '@tanstack/table-core';
import { type SessionTableFeatures, sessionTableColumns, sessionTableFeatures } from './session-columns';

export interface SessionTableModelInput {
  readonly canLoadCampaignChildren?: boolean;
  readonly expanded: ExpandedState;
  readonly rows: SessionPresentationRow[];
}

export type SessionTableRow = Row<SessionTableFeatures, SessionPresentationRow>;

export interface SessionTableModel {
  readonly allRows: readonly SessionTableRow[];
  readonly rows: readonly SessionTableRow[];
}

/**
 * The adapter intentionally uses Table Core without a framework binding. The
 * server owns ordering; core owns stable row identity and expanded projections.
 * The component owns every state slice and rebuilds the model whenever one
 * changes, so table-internal state updates are never observed: nothing
 * subscribes to `table.store`, and no `on…Change` callback is registered.
 */
export const createSessionTableModel = (input: SessionTableModelInput): SessionTableModel => {
  const table = constructTable<SessionTableFeatures, SessionPresentationRow>({
    columns: [...sessionTableColumns],
    // Table Core reads this array; keep the caller-owned reference to avoid a full copy on each append.
    data: input.rows,
    features: sessionTableFeatures,
    getRowCanExpand: (row) =>
      Boolean(
        row.original.children?.length ||
          (row.original.campaignKey && input.canLoadCampaignChildren && (row.original.campaignTotalCount ?? 0) > 1),
      ),
    getRowId: (row) => row.rowId,
    getSubRows: (row) => row.children ?? [],
    renderFallbackValue: '',
    state: { expanded: input.expanded },
  });

  return {
    allRows: table.getCoreRowModel().flatRows,
    rows: table.getRowModel().rows,
  };
};

export const toggleSessionRowExpanded = (expanded: ExpandedState, rowId: string): ExpandedState => {
  const current = typeof expanded === 'object' ? expanded : {};
  return { ...current, [rowId]: !current[rowId] };
};

/** Where a selection starts and ends: two selections with the same text can cover different text. */
export type SelectionSnapshot = Pick<Selection, 'anchorNode' | 'anchorOffset' | 'focusNode' | 'focusOffset'>;

/** Copies the selection's boundaries, since the browser keeps changing the live object. */
export const snapshotSelection = (selection: SelectionSnapshot | null): SelectionSnapshot | null =>
  selection === null
    ? null
    : {
        anchorNode: selection.anchorNode,
        anchorOffset: selection.anchorOffset,
        focusNode: selection.focusNode,
        focusOffset: selection.focusOffset,
      };

const isSameSelection = (selection: SelectionSnapshot, other: SelectionSnapshot | null): boolean =>
  other !== null &&
  selection.anchorNode === other.anchorNode &&
  selection.anchorOffset === other.anchorOffset &&
  selection.focusNode === other.focusNode &&
  selection.focusOffset === other.focusOffset;

/**
 * A row click that ends a drag selection is a copy gesture, not a request to open the row: it is
 * ignored when the document selection holds non-blank text that touches the row and that the
 * press itself made. `selectedAtPress` is the selection when the pointer went down: a click on a
 * selection that already existed is a plain click, since the browser keeps that selection until
 * the click. The comparison is by boundaries, not text, because rows often repeat a title, a
 * model or a project. A double or triple click still opens on its first click, before any
 * selection exists.
 */
export const isTextSelectionGesture = (
  selection: (Pick<Selection, 'containsNode' | 'isCollapsed' | 'toString'> & SelectionSnapshot) | null,
  row: Node,
  selectedAtPress: SelectionSnapshot | null,
): boolean => {
  if (selection === null || selection.isCollapsed) {
    return false;
  }
  return (
    selection.toString().trim() !== '' &&
    !isSameSelection(selection, selectedAtPress) &&
    selection.containsNode(row, true)
  );
};
