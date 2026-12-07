import type { ProjectGroupConfig } from '@ai-usage/report-core/project-group';

/**
 * The project group editor's list: the groups it shows and builds every save from, and what the view
 * showed when the list was last read from it.
 */
export interface ProjectGroupEditorList {
  readonly groups: readonly ProjectGroupConfig[];
  /** The revision of the view the list was last read from. */
  readonly readAt: string;
  /** The groups array of the view the list was last read from (its reference, as the view hands it). */
  readonly readFrom: readonly ProjectGroupConfig[];
}

/** What the view shows: the groups of the revision on screen, and that revision. */
export interface ProjectGroupEditorView {
  readonly groups: readonly ProjectGroupConfig[];
  readonly revision: string;
}

export const projectGroupEditorListFrom = (view: ProjectGroupEditorView): ProjectGroupEditorList => ({
  groups: [...view.groups],
  readAt: view.revision,
  readFrom: view.groups,
});

/**
 * The list once the view has (perhaps) moved. The groups the editor shows and saves from are the groups of
 * the revision its next save names: when the revision on screen changes, the list is read again from it,
 * even when its groups array is the one already read (Query's structural sharing keeps the reference of
 * deep-equal groups across revisions, and the list may hold groups its own save wrote since).
 */
export const projectGroupEditorListAfterView = (
  list: ProjectGroupEditorList,
  view: ProjectGroupEditorView,
): ProjectGroupEditorList =>
  view.revision === list.readAt && view.groups === list.readFrom ? list : projectGroupEditorListFrom(view);

/** The list once a save of `saved` was accepted: it shows the groups it wrote. */
export const projectGroupEditorListAfterSave = (
  list: ProjectGroupEditorList,
  saved: readonly ProjectGroupConfig[],
): ProjectGroupEditorList => ({ ...list, groups: [...saved] });
